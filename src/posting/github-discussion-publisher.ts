import type { CategorySlugs, RepositoryRef } from "../config";
import type { Category, CreatedDiscussion } from "../domain";
import { ConfigurationError } from "../env";
import {
  type FetchLike,
  GitHubApiError,
  githubApi,
  githubHeaders,
  toGitHubError,
} from "./github-api";
import type { InstallationTokenSource } from "./github-app-auth";

export interface NewDiscussion {
  category: Category;
  title: string;
  body: string;
}

/** Where posts go; the handler sees only this, so tests swap in a fake. */
export interface DiscussionPublisher {
  createDiscussion(discussion: NewDiscussion): Promise<CreatedDiscussion>;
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

const createDiscussionMutation = `mutation($input: CreateDiscussionInput!) {
  createDiscussion(input: $input) { discussion { id url } }
}`;

/**
 * Creates discussions with GraphQL. Category ids are looked up by slug at runtime (and
 * cached for the life of this object, one request) so the config holds readable slugs
 * and renaming a category in GitHub does not need a deploy.
 */
export class GitHubDiscussionPublisher implements DiscussionPublisher {
  private target: Promise<RepositoryTarget> | undefined;

  constructor(
    private readonly tokens: InstallationTokenSource,
    private readonly repository: RepositoryRef,
    private readonly slugs: CategorySlugs,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {}

  async createDiscussion(discussion: NewDiscussion): Promise<CreatedDiscussion> {
    const target = await this.resolveTarget();
    const slug = this.slugs[discussion.category];
    const categoryId = target.categoryIds.get(slug);
    if (!categoryId) {
      const repo = `${this.repository.owner}/${this.repository.name}`;
      throw new ConfigurationError(`${repo} has no Discussions category with slug "${slug}"`);
    }
    const data = await this.graphql<{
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
    const data = await this.graphql<{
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

  private async graphql<T>(
    action: string,
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const token = await this.tokens.token();
    const headers = githubHeaders(`Bearer ${token}`);
    headers.set("Content-Type", "application/json");
    const response = await this.fetchFn(`${githubApi}/graphql`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) throw await toGitHubError(response, action);
    const payload = (await response.json()) as {
      data?: T | null;
      errors?: { message?: unknown }[];
    };
    // GraphQL reports failures (missing permission, validation) with HTTP 200.
    if (payload.errors && 0 < payload.errors.length) {
      const messages = payload.errors.map((error) => String(error.message)).join("; ");
      throw new GitHubApiError(`${action}: ${messages}`, response.status);
    }
    if (!payload.data) throw new GitHubApiError(`${action}: response has no data`, response.status);
    return payload.data;
  }
}
