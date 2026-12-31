export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const githubApi = "https://api.github.com";

/** Failure talking to GitHub; the handler turns it into the "try again later" page. */
export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubApiError";
  }
}

export function githubHeaders(authorization: string): Headers {
  return new Headers({
    Accept: "application/vnd.github+json",
    Authorization: authorization,
    "X-GitHub-Api-Version": "2022-11-28",
    // GitHub rejects requests without a User-Agent.
    "User-Agent": "audiflow-community-gateway",
  });
}

export async function toGitHubError(response: Response, action: string): Promise<GitHubApiError> {
  // Capped so a large HTML error page does not flood the logs.
  const body = (await response.text()).slice(0, 300);
  return new GitHubApiError(`${action}: HTTP ${response.status} ${body}`, response.status);
}
