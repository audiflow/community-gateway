import type { TtlCache } from "../cache";
import type { FetchLike } from "../posting/github-api";

/** A public document Claude answers from; `url` is where a reader can open it. */
export interface GroundingDocument {
  url: string;
  title: string;
  text: string;
}

/** Where the documentation comes from; tests use a fake. */
export interface GroundingSource {
  documents(): Promise<readonly GroundingDocument[]>;
}

export interface GroundingFile {
  repository: string;
  path: string;
}

/**
 * Fixed rather than listed through the GitHub API: the App is installed only on
 * audiflow/community, and the unauthenticated API limit is shared by every Worker on the
 * same Cloudflare address. A new FR document needs a line here.
 * docs/fr/10-voice-commands.md is left out on purpose: voice commands were removed from
 * the app and that file is a historical spec, so answering from it would be wrong.
 */
export const groundingFiles: readonly GroundingFile[] = [
  ...[
    "01-app-foundation.md",
    "02-podcast-discovery.md",
    "03-subscription-feeds.md",
    "04-audio-playback.md",
    "05-download-and-queue.md",
    "06-preset.md",
    "07-stations.md",
    "08-transcript-chapters.md",
    "09-sleep-timer.md",
    "11-play-order.md",
    "12-background-refresh.md",
    "13-library.md",
    "14-settings.md",
    "15-links-and-sharing.md",
    "16-app-lifecycle.md",
    "17-podcast-detail.md",
    "18-parental-control.md",
    "19-car-playback.md",
    "20-backup-restore.md",
  ].map((name) => ({ repository: "audiflow/audiflow", path: `docs/fr/${name}` })),
  { repository: "audiflow/audiflow-preset", path: "README.md" },
  { repository: "audiflow/audiflow-preset", path: "docs/overview.md" },
];

const fullTtlMs = 60 * 60 * 1000;
// A partial load (one file failed) is kept only briefly so the missing file is retried soon.
const partialTtlMs = 60 * 1000;

/** Fetches the files from raw.githubusercontent.com and keeps them in an isolate-wide cache. */
export class GitHubRawDocuments implements GroundingSource {
  constructor(
    private readonly cache: TtlCache<readonly GroundingDocument[]>,
    private readonly now: () => number,
    private readonly files: readonly GroundingFile[] = groundingFiles,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {}

  documents(): Promise<readonly GroundingDocument[]> {
    return this.cache.get(this.now(), () => this.load());
  }

  private async load(): Promise<{ value: readonly GroundingDocument[]; ttlMs: number }> {
    const results = await Promise.allSettled(this.files.map((f) => this.fetchFile(f)));
    const documents: GroundingDocument[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") documents.push(result.value);
      else console.error(`grounding file ${this.files[index]?.path} failed`, result.reason);
    });
    if (documents.length === 0) throw new Error("no grounding document could be fetched");
    const complete = documents.length === this.files.length;
    return { value: documents, ttlMs: complete ? fullTtlMs : partialTtlMs };
  }

  private async fetchFile(file: GroundingFile): Promise<GroundingDocument> {
    const raw = `https://raw.githubusercontent.com/${file.repository}/main/${file.path}`;
    const response = await this.fetchFn(raw, { method: "GET" });
    if (!response.ok) throw new Error(`${raw}: HTTP ${response.status}`);
    const text = stripFrontmatter(await response.text());
    return {
      url: `https://github.com/${file.repository}/blob/main/${file.path}`,
      title: firstHeading(text) ?? file.path,
      text,
    };
  }
}

/** The kusara metadata block is for the doc graph, not for answering questions. */
export function stripFrontmatter(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

function firstHeading(text: string): string | undefined {
  return /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
}

// Sonnet reads ~3-4 English characters per token; ~60k characters keeps the prompt near
// 20k tokens, which bounds cost and keeps the call inside the waitUntil time limit.
export const groundingBudgetChars = 60_000;
export const perDocumentMaxChars = 16_000;

/**
 * Picks the documents most likely to answer the post by simple word overlap, within the
 * budget. Ties keep the configured order, so overview documents early in the list win.
 */
export function selectDocuments(
  documents: readonly GroundingDocument[],
  query: string,
  budgetChars: number = groundingBudgetChars,
): GroundingDocument[] {
  const terms = new Set(keywords(query));
  const scored = documents.map((document, index) => {
    const words = new Set(keywords(`${document.title}\n${document.text}`));
    let score = 0;
    for (const term of terms) if (words.has(term)) score += 1;
    return { document, index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: GroundingDocument[] = [];
  let used = 0;
  for (const { document } of scored) {
    const text = document.text.slice(0, perDocumentMaxChars);
    if (budgetChars < used + text.length) continue;
    selected.push({ ...document, text });
    used += text.length;
  }
  return selected;
}

const stopWords = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "not",
  "are",
  "was",
  "but",
  "can",
  "when",
  "what",
  "how",
  "does",
  "app",
  "audiflow",
  "please",
  "there",
  "would",
]);

/**
 * Lowercase Latin words of three or more letters, and two-character windows of Japanese
 * text, which has no spaces to split on. Good enough to rank a few dozen documents.
 */
export function keywords(text: string): string[] {
  const out: string[] = [];
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (3 <= word.length && !stopWords.has(word)) out.push(word);
  }
  for (const run of text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu) ??
    []) {
    const chars = [...run];
    for (let i = 0; i + 1 < chars.length; i += 1) out.push(`${chars[i]}${chars[i + 1]}`);
  }
  return out;
}
