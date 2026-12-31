import { readFileIfExists, writeFileAtomic } from "./files.ts";
import { asArray, asInteger, asRecord, asString, errorMessage, parseJson } from "./json.ts";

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
 * A fixed list rather than a directory listing through the API: one fetch per file from
 * raw.githubusercontent.com needs no token and no API quota. A new FR document needs a
 * line here. docs/fr/10-voice-commands.md is left out on purpose: voice commands were
 * removed from the app and that file is a historical spec, so answering from it would be
 * wrong.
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

/** The docs change a few times a week; an hour keeps runs every 5 minutes off the network. */
export const fullTtlMs = 60 * 60 * 1000;
// A partial load (one file failed) is kept only briefly so the missing file is retried soon.
export const partialTtlMs = 5 * 60 * 1000;

export type FetchText = (url: string) => Promise<{ ok: boolean; status: number; text: string }>;

export const fetchText: FetchText = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  return { ok: response.ok, status: response.status, text: await response.text() };
};

/** Fetches the files from raw.githubusercontent.com and caches them in one file on disk. */
export class DiskCachedGrounding implements GroundingSource {
  private readonly cachePath: string;
  private readonly now: () => number;
  private readonly fetchFn: FetchText;
  private readonly files: readonly GroundingFile[];
  private readonly log: (message: string) => void;

  constructor(options: {
    cachePath: string;
    now: () => number;
    fetchFn?: FetchText;
    files?: readonly GroundingFile[];
    log?: (message: string) => void;
  }) {
    this.cachePath = options.cachePath;
    this.now = options.now;
    this.fetchFn = options.fetchFn ?? fetchText;
    this.files = options.files ?? groundingFiles;
    this.log = options.log ?? (() => {});
  }

  async documents(): Promise<readonly GroundingDocument[]> {
    const cached = await this.readCache();
    if (cached && this.now() < cached.fetchedAt + cached.ttlMs) return cached.documents;
    const results = await Promise.allSettled(this.files.map((file) => this.fetchFile(file)));
    const documents: GroundingDocument[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") documents.push(result.value);
      else
        this.log(
          `grounding file ${this.files[index]?.path} failed: ${errorMessage(result.reason)}`,
        );
    });
    if (documents.length === 0) {
      // Old documentation is better than none while GitHub is unreachable.
      if (cached) return cached.documents;
      throw new Error("no grounding document could be fetched");
    }
    const ttlMs = documents.length === this.files.length ? fullTtlMs : partialTtlMs;
    await writeFileAtomic(
      this.cachePath,
      JSON.stringify({ fetchedAt: this.now(), ttlMs, documents }),
    );
    return documents;
  }

  private async readCache(): Promise<
    { fetchedAt: number; ttlMs: number; documents: GroundingDocument[] } | undefined
  > {
    const record = asRecord(parseJson((await readFileIfExists(this.cachePath)) ?? ""));
    const fetchedAt = asInteger(record?.fetchedAt);
    const ttlMs = asInteger(record?.ttlMs);
    if (fetchedAt === undefined || ttlMs === undefined) return undefined;
    const documents: GroundingDocument[] = [];
    for (const item of asArray(record?.documents)) {
      const doc = asRecord(item);
      const url = asString(doc?.url);
      const title = asString(doc?.title);
      const text = asString(doc?.text);
      if (url !== undefined && title !== undefined && text !== undefined) {
        documents.push({ url, title, text });
      }
    }
    return documents.length === 0 ? undefined : { fetchedAt, ttlMs, documents };
  }

  private async fetchFile(file: GroundingFile): Promise<GroundingDocument> {
    const raw = `https://raw.githubusercontent.com/${file.repository}/main/${file.path}`;
    const response = await this.fetchFn(raw);
    if (!response.ok) throw new Error(`${raw}: HTTP ${response.status}`);
    const text = stripFrontmatter(response.text);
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
// 20k tokens, which bounds how much of the owner's subscription quota one post uses.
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
