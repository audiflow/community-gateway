import type { RepositoryRef } from "../config";
import type { PublishedPost } from "../follow-up/seams";
import type { GitHubGraphqlClient } from "../posting/github-graphql";

/** An existing discussion that might ask the same thing. Its text is untrusted. */
export interface DuplicateCandidate {
  number: number;
  title: string;
  url: string;
  excerpt: string;
}

/** Finds earlier discussions like a new post; tests use a fake. */
export interface DuplicateFinder {
  candidates(post: PublishedPost): Promise<readonly DuplicateCandidate[]>;
}

export const maxCandidates = 5;
const maxSearchTerms = 6;
const excerptMaxChars = 600;

const searchQuery = `query($q: String!, $first: Int!) {
  search(query: $q, type: DISCUSSION, first: $first) {
    nodes { ... on Discussion { id number title url bodyText } }
  }
}`;

// Words too common to narrow the search. Operators (OR, AND, NOT) are harmless once
// lowercased but are dropped too, to keep the query readable in logs.
const ignoredTerms = new Set([
  "the",
  "and",
  "for",
  "with",
  "how",
  "what",
  "why",
  "can",
  "not",
  "does",
  "is",
  "it",
  "to",
  "in",
  "on",
  "of",
  "an",
  "or",
  "app",
  "audiflow",
]);

/**
 * Words of the title, and of the body when the title is short, as GitHub search terms.
 * Only letters and digits survive, so the post cannot add qualifiers such as "repo:" and
 * widen the search beyond the community repository.
 */
export function searchTerms(title: string, body: string): string[] {
  const terms: string[] = [];
  const add = (source: string) => {
    for (const term of source.match(/[\p{L}\p{N}]+/gu) ?? []) {
      const lower = term.toLowerCase();
      if ([...lower].length < 2 || ignoredTerms.has(lower) || terms.includes(lower)) continue;
      if (terms.length < maxSearchTerms) terms.push(lower);
    }
  };
  add(title);
  if (terms.length < 3) add(body);
  return terms;
}

/** GraphQL search over the community repository's discussions, most relevant first. */
export class GitHubDiscussionSearch implements DuplicateFinder {
  constructor(
    private readonly client: GitHubGraphqlClient,
    private readonly repository: RepositoryRef,
  ) {}

  async candidates(post: PublishedPost): Promise<readonly DuplicateCandidate[]> {
    const terms = searchTerms(post.title, post.body);
    if (terms.length === 0) return [];
    const repo = `${this.repository.owner}/${this.repository.name}`;
    const data = await this.client.request<{
      search?: { nodes?: (Record<string, unknown> | null)[] } | null;
    }>("Search discussions", searchQuery, {
      q: `repo:${repo} ${terms.join(" OR ")}`,
      // One extra in case the new discussion itself is already indexed.
      first: maxCandidates + 1,
    });
    const found: DuplicateCandidate[] = [];
    for (const node of data.search?.nodes ?? []) {
      const candidate = toCandidate(node);
      if (!candidate || node?.id === post.discussion.id || candidate.url === post.discussion.url) {
        continue;
      }
      if (found.length < maxCandidates) found.push(candidate);
    }
    return found;
  }
}

function toCandidate(
  node: Record<string, unknown> | null | undefined,
): DuplicateCandidate | undefined {
  if (!node) return undefined;
  const { number, title, url, bodyText } = node;
  if (typeof number !== "number" || typeof title !== "string" || typeof url !== "string") {
    return undefined;
  }
  const excerpt = typeof bodyText === "string" ? bodyText.slice(0, excerptMaxChars) : "";
  return { number, title, url, excerpt };
}
