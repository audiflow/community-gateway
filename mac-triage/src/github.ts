import type { RepositoryRef } from "./config.ts";
import { ghTimeoutMs, listPageSize, maxListPages } from "./config.ts";
import {
  asArray,
  asBoolean,
  asInteger,
  asRecord,
  asString,
  type JsonRecord,
  parseJson,
} from "./json.ts";
import type { CommandRunner } from "./runner.ts";

export interface DiscussionComment {
  authorLogin: string | null;
  authorAssociation: string;
}

/** A discussion as the script sees it. Title and body are untrusted public text. */
export interface Discussion {
  id: string;
  number: number;
  title: string;
  body: string;
  url: string;
  categorySlug: string;
  createdAt: string;
  closed: boolean;
  locked: boolean;
  isAnswered: boolean;
  authorLogin: string | null;
  authorAssociation: string;
  labels: readonly string[];
  comments: readonly DiscussionComment[];
}

/** A search result; its text is untrusted like any discussion. */
export interface DiscussionSearchHit {
  id: string;
  number: number;
  title: string;
  url: string;
  bodyText: string;
}

/** What the script needs from GitHub; tests use a fake. */
export interface CommunityGitHub {
  listDiscussions(): Promise<readonly Discussion[]>;
  /** One discussion by number, whatever its state or labels (the `triage` command). */
  getDiscussion(number: number): Promise<Discussion>;
  /** `terms` must already be letters and digits only (see `searchTerms`). */
  searchDiscussions(
    terms: readonly string[],
    first: number,
  ): Promise<readonly DiscussionSearchHit[]>;
  /** Returns the new comment's URL. */
  addComment(discussionId: string, body: string): Promise<string>;
  addLabels(discussionId: string, labelNames: readonly string[]): Promise<void>;
}

export class GitHubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubError";
  }
}

// Shared by the list and the single-discussion query so both parse into the same shape.
const discussionFields = `id number title body url createdAt closed locked isAnswered authorAssociation
        author { login }
        category { slug }
        labels(first: 30) { nodes { name } }
        comments(first: 50) { nodes { authorAssociation author { login } } }`;

const listQuery = `query($owner: String!, $name: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    discussions(first: $first, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${discussionFields}
      }
    }
  }
}`;

const discussionQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    discussion(number: $number) {
      ${discussionFields}
    }
  }
}`;

const searchQuery = `query($q: String!, $first: Int!) {
  search(query: $q, type: DISCUSSION, first: $first) {
    nodes { ... on Discussion { id number title url bodyText } }
  }
}`;

const labelsQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { labels(first: 100) { nodes { id name } } }
}`;

const addCommentMutation = `mutation($discussionId: ID!, $body: String!) {
  addDiscussionComment(input: {discussionId: $discussionId, body: $body}) { comment { url } }
}`;

const addLabelsMutation = `mutation($labelableId: ID!, $labelIds: [ID!]!) {
  addLabelsToLabelable(input: {labelableId: $labelableId, labelIds: $labelIds}) { clientMutationId }
}`;

/**
 * GitHub through the owner's `gh` login. Every request goes to `gh api graphql` as a JSON
 * body on stdin, so discussion text and replies never become command-line arguments.
 */
export class GhCliGitHub implements CommunityGitHub {
  private readonly runner: CommandRunner;
  private readonly repository: RepositoryRef;
  private readonly ghPath: string;
  private labelIds: Map<string, string> | undefined;

  constructor(runner: CommandRunner, repository: RepositoryRef, ghPath = "gh") {
    this.runner = runner;
    this.repository = repository;
    this.ghPath = ghPath;
  }

  async listDiscussions(): Promise<readonly Discussion[]> {
    const found: Discussion[] = [];
    let after: string | null = null;
    for (let page = 0; page < maxListPages; page += 1) {
      const data = await this.graphql("List discussions", listQuery, {
        owner: this.repository.owner,
        name: this.repository.name,
        first: listPageSize,
        after,
      });
      const connection = asRecord(asRecord(asRecord(data.repository)?.discussions));
      if (!connection) throw new GitHubError("List discussions: repository not found");
      for (const node of asArray(connection.nodes)) {
        const discussion = toDiscussion(node);
        if (discussion) found.push(discussion);
      }
      const pageInfo = asRecord(connection.pageInfo);
      const cursor = asString(pageInfo?.endCursor);
      if (asBoolean(pageInfo?.hasNextPage) !== true || cursor === undefined) break;
      after = cursor;
    }
    return found;
  }

  async getDiscussion(number: number): Promise<Discussion> {
    const data = await this.graphql("Get discussion", discussionQuery, {
      owner: this.repository.owner,
      name: this.repository.name,
      number,
    });
    const discussion = toDiscussion(asRecord(data.repository)?.discussion);
    if (!discussion) throw new GitHubError(`Get discussion: #${number} not found`);
    return discussion;
  }

  async searchDiscussions(
    terms: readonly string[],
    first: number,
  ): Promise<readonly DiscussionSearchHit[]> {
    if (terms.length === 0) return [];
    const repo = `${this.repository.owner}/${this.repository.name}`;
    const data = await this.graphql("Search discussions", searchQuery, {
      q: `repo:${repo} ${terms.join(" OR ")}`,
      first,
    });
    const hits: DiscussionSearchHit[] = [];
    for (const node of asArray(asRecord(data.search)?.nodes)) {
      const record = asRecord(node);
      const id = asString(record?.id);
      const number = asInteger(record?.number);
      const title = asString(record?.title);
      const url = asString(record?.url);
      if (id === undefined || number === undefined || title === undefined || url === undefined) {
        continue;
      }
      hits.push({ id, number, title, url, bodyText: asString(record?.bodyText) ?? "" });
    }
    return hits;
  }

  async addComment(discussionId: string, body: string): Promise<string> {
    const data = await this.graphql("Add comment", addCommentMutation, { discussionId, body });
    const url = asString(asRecord(asRecord(data.addDiscussionComment)?.comment)?.url);
    if (url === undefined) throw new GitHubError("Add comment: response has no comment URL");
    return url;
  }

  async addLabels(discussionId: string, labelNames: readonly string[]): Promise<void> {
    const ids = await this.resolveLabels(labelNames);
    await this.graphql("Add labels", addLabelsMutation, {
      labelableId: discussionId,
      labelIds: ids,
    });
  }

  private async resolveLabels(names: readonly string[]): Promise<string[]> {
    if (!this.labelIds) {
      const data = await this.graphql("List labels", labelsQuery, {
        owner: this.repository.owner,
        name: this.repository.name,
      });
      const map = new Map<string, string>();
      for (const node of asArray(asRecord(asRecord(data.repository)?.labels)?.nodes)) {
        const record = asRecord(node);
        const id = asString(record?.id);
        const name = asString(record?.name);
        if (id !== undefined && name !== undefined) map.set(name, id);
      }
      this.labelIds = map;
    }
    const labelIds = this.labelIds;
    const missing = names.filter((name) => !labelIds.has(name));
    if (0 < missing.length) {
      // Labels are created by the owner (see mac-triage/README.md), never by the script.
      throw new GitHubError(`Labels missing in the repository: ${missing.join(", ")}`);
    }
    return names.map((name) => labelIds.get(name) ?? "");
  }

  private async graphql(
    action: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<JsonRecord> {
    const result = await this.runner.run(this.ghPath, ["api", "graphql", "--input", "-"], {
      input: JSON.stringify({ query, variables }),
      timeoutMs: ghTimeoutMs,
    });
    const payload = asRecord(parseJson(result.stdout));
    const errors = asArray(payload?.errors);
    // gh exits non-zero on GraphQL errors but still prints the payload; prefer its message.
    if (0 < errors.length) {
      const messages = errors.map((error) => String(asRecord(error)?.message)).join("; ");
      throw new GitHubError(`${action}: ${messages}`);
    }
    if (result.exitCode !== 0) {
      throw new GitHubError(`${action}: gh exited ${result.exitCode}: ${result.stderr.trim()}`);
    }
    const data = asRecord(payload?.data);
    if (!data) throw new GitHubError(`${action}: response has no data`);
    return data;
  }
}

function toDiscussion(node: unknown): Discussion | undefined {
  const record = asRecord(node);
  if (!record) return undefined;
  const id = asString(record.id);
  const number = asInteger(record.number);
  const title = asString(record.title);
  const url = asString(record.url);
  if (id === undefined || number === undefined || title === undefined || url === undefined) {
    return undefined;
  }
  const labels: string[] = [];
  for (const label of asArray(asRecord(record.labels)?.nodes)) {
    const name = asString(asRecord(label)?.name);
    if (name !== undefined) labels.push(name);
  }
  const comments: DiscussionComment[] = [];
  for (const comment of asArray(asRecord(record.comments)?.nodes)) {
    const commentRecord = asRecord(comment);
    if (!commentRecord) continue;
    comments.push({
      authorLogin: authorLogin(commentRecord),
      authorAssociation: asString(commentRecord.authorAssociation) ?? "NONE",
    });
  }
  return {
    id,
    number,
    title,
    body: asString(record.body) ?? "",
    url,
    categorySlug: asString(asRecord(record.category)?.slug) ?? "",
    createdAt: asString(record.createdAt) ?? "",
    // Missing flags count as "closed/locked/answered" so an odd response is skipped, not answered.
    closed: asBoolean(record.closed) ?? true,
    locked: asBoolean(record.locked) ?? true,
    isAnswered: asBoolean(record.isAnswered) ?? false,
    authorLogin: authorLogin(record),
    authorAssociation: asString(record.authorAssociation) ?? "NONE",
    labels,
    comments,
  };
}

function authorLogin(record: JsonRecord): string | null {
  return asString(asRecord(record.author)?.login) ?? null;
}
