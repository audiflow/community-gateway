import {
  type FetchLike,
  GitHubApiError,
  githubApi,
  githubHeaders,
  toGitHubError,
} from "./github-api";
import type { InstallationTokenSource } from "./github-app-auth";

/** GraphQL calls authenticated as the App installation; shared by posting and search. */
export class GitHubGraphqlClient {
  constructor(
    private readonly tokens: InstallationTokenSource,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {}

  async request<T>(action: string, query: string, variables: Record<string, unknown>): Promise<T> {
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
