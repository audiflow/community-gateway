import type { CategorySlugs, RepositoryRef } from "../config";
import type { Category, CreatedDiscussion } from "../domain";
import { ConfigurationError } from "../env";
import type { FetchLike } from "./github-api";
import type { InstallationTokenSource } from "./github-app-auth";
import { GitHubGraphqlClient } from "./github-graphql";

export interface NewDiscussion {
  category: Category;
  title: string;
  body: string;
}

/** Where posts go; the handler sees only this, so tests swap in a fake. */
export interface DiscussionPublisher {
  createDiscussion(discussion: NewDiscussion): Promise<CreatedDiscussion>;
}

export interface PostedComment {
  url: string;
}

/** Replies under an existing discussion (AI answers and owner-approved drafts). */
export interface DiscussionCommenter {
  /** `discussionId` is the GraphQL node id; `body` is Markdown, already made safe. */
  addComment(discussionId: string, body: string): Promise<PostedComment>;
}

interface RepositoryTarget {
  repositoryId: string;
  categoryIds: ReadonlyMap<string, string>;
}

const repositoryQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    id
    discussionCategories(first: 100) { nodes { id slug } }
  }
}`;

const addCommentMutation = `mutation($input: AddDiscussionCommentInput!) {
  addDiscussionComment(input: $input) { comment { url } }
}`;

const createDiscussionMutation = `mutation($input: CreateDiscussionInput!) {
  createDiscussion(input: $input) { discussion { id url } }
}`;

/**
 * Creates discussions with GraphQL. Category ids are looked up by slug at runtime (and
 * cached for the life of this object, one request) so the config holds readable slugs
 * and renaming a category in GitHub does not need a deploy.
 */
export class GitHubDiscussionPublisher implements DiscussionPublisher, DiscussionCommenter {
  private target: Promise<RepositoryTarget> | undefined;
  private readonly client: GitHubGraphqlClient;

  constructor(
    tokens: InstallationTokenSource,
    private readonly repository: RepositoryRef,
    private readonly slugs: CategorySlugs,
    fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {
    this.client = new GitHubGraphqlClient(tokens, fetchFn);
  }

  async addComment(discussionId: string, body: string): Promise<PostedComment> {
    const data = await this.client.request<{
      addDiscussionComment?: { comment?: { url?: unknown } | null } | null;
    }>("Add discussion comment", addCommentMutation, { input: { discussionId, body } });
    const url = data.addDiscussionComment?.comment?.url;
    if (typeof url !== "string") throw new Error("Add discussion comment: response has no comment");
    return { url };
  }

  async createDiscussion(discussion: NewDiscussion): Promise<CreatedDiscussion> {
    const target = await this.resolveTarget();
    const slug = this.slugs[discussion.category];
    const categoryId = target.categoryIds.get(slug);
    if (!categoryId) {
      const repo = `${this.repository.owner}/${this.repository.name}`;
      throw new ConfigurationError(`${repo} has no Discussions category with slug "${slug}"`);
    }
    const data = await this.client.request<{
      createDiscussion?: { discussion?: { id?: unknown; url?: unknown } | null } | null;
    }>("Create discussion", createDiscussionMutation, {
      input: {
        repositoryId: target.repositoryId,
        categoryId,
        title: discussion.title,
        body: discussion.body,
      },
    });
    const created = data.createDiscussion?.discussion;
    if (typeof created?.id !== "string" || typeof created.url !== "string") {
      throw new Error("Create discussion: response has no discussion");
    }
    return { id: created.id, url: created.url };
  }

  private resolveTarget(): Promise<RepositoryTarget> {
    if (!this.target) {
      this.target = this.fetchTarget();
      // A failed lookup must not stay cached as a rejected promise.
      this.target.catch(() => {
        this.target = undefined;
      });
    }
    return this.target;
  }

  private async fetchTarget(): Promise<RepositoryTarget> {
    const data = await this.client.request<{
      repository?: {
        id?: unknown;
        discussionCategories?: { nodes?: ({ id?: unknown; slug?: unknown } | null)[] };
      } | null;
    }>("Look up discussion categories", repositoryQuery, {
      owner: this.repository.owner,
      name: this.repository.name,
    });
    const repository = data.repository;
    if (!repository || typeof repository.id !== "string") {
      const repo = `${this.repository.owner}/${this.repository.name}`;
      throw new ConfigurationError(`${repo} is not visible to the GitHub App installation`);
    }
    const categoryIds = new Map<string, string>();
    for (const node of repository.discussionCategories?.nodes ?? []) {
      if (typeof node?.id === "string" && typeof node.slug === "string") {
        categoryIds.set(node.slug, node.id);
      }
    }
    return { repositoryId: repository.id, categoryIds };
  }
}
