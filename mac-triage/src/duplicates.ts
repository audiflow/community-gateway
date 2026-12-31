import type { CommunityGitHub, Discussion } from "./github.ts";

/** An existing discussion that might ask the same thing. Its text is untrusted. */
export interface DuplicateCandidate {
  number: number;
  title: string;
  url: string;
  excerpt: string;
}

export const maxCandidates = 5;
const maxSearchTerms = 6;
const excerptMaxChars = 600;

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

/** Earlier discussions like this one, most relevant first, never the discussion itself. */
export async function findDuplicateCandidates(
  github: CommunityGitHub,
  discussion: Discussion,
): Promise<DuplicateCandidate[]> {
  const terms = searchTerms(discussion.title, discussion.body);
  if (terms.length === 0) return [];
  // One extra because the discussion itself is usually indexed.
  const hits = await github.searchDiscussions(terms, maxCandidates + 1);
  const found: DuplicateCandidate[] = [];
  for (const hit of hits) {
    if (hit.id === discussion.id || hit.number === discussion.number) continue;
    if (found.length < maxCandidates) {
      found.push({
        number: hit.number,
        title: hit.title,
        url: hit.url,
        excerpt: hit.bodyText.slice(0, excerptMaxChars),
      });
    }
  }
  return found;
}
