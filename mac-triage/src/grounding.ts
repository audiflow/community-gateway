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

/**
 * A short, readable id for a document, such as "audiflow/docs/fr/09-sleep-timer". It is
 * derived from the URL rather than stored, so grounding caches written before ids existed
 * still load, and it is unique because the URL names the repository and the path.
 */
export function documentId(document: Pick<GroundingDocument, "url">): string {
  const match = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/blob\/[^/]+\/(.+?)(?:\.md)?$/.exec(
    document.url,
  );
  return match ? `${match[1]}/${match[2]}` : document.url;
}

/** One line of the table of contents the selection call reads instead of whole documents. */
export interface ContentsEntry {
  id: string;
  title: string;
  /** The document's opening paragraph, which in the FR docs is a one-sentence summary. */
  summary: string;
  /** Level-two and level-three headings, written with their "##" / "###" marks. */
  headings: string[];
}

// The FR docs share the same top-level headings (Purpose, User-visible Behavior, ...), so
// the opening summary is what tells them apart; a few hundred characters is enough for it.
export const summaryMaxChars = 300;

export function contentsEntry(document: GroundingDocument): ContentsEntry {
  const lines = stripFrontmatter(document.text).split(/\r?\n/);
  const headings: string[] = [];
  const summary: string[] = [];
  let inFence = false;
  let summaryDone = false;
  for (const line of lines) {
    // A "#" inside a code block is a shell comment or a sample, not a heading.
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      if (0 < summary.length) summaryDone = true;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      headings.push(`${heading[1]} ${heading[2]}`);
      if (0 < summary.length) summaryDone = true;
      continue;
    }
    if (summaryDone || /^#\s/.test(line)) continue;
    const trimmed = line.replace(/^\s*>\s?/, "").trim();
    if (trimmed === "") {
      if (0 < summary.length) summaryDone = true;
      continue;
    }
    summary.push(trimmed);
  }
  return {
    id: documentId(document),
    title: document.title,
    summary: summary.join(" ").slice(0, summaryMaxChars),
    headings,
  };
}

export function tableOfContents(documents: readonly GroundingDocument[]): ContentsEntry[] {
  return documents.map(contentsEntry);
}

/**
 * The selection call names at most this many documents. One feature question is answered
 * by one FR doc; a few more cover posts that touch two features (say, downloads and the
 * queue) without making the answer prompt much larger than the budget below allows.
 */
export const maxSelectedDocuments = 4;

// Whole FR docs are sent, not excerpts: the largest (04-audio-playback) is ~29k characters
// and 09-sleep-timer ~15k, so 40k leaves room for the docs to grow before one is cut. The
// total of 80k characters is ~20-25k tokens at Sonnet's ~3-4 English characters per token:
// four typical FR docs (~12k each) fit whole, and the largest with three ~16k ones still
// fits. That bounds how much of the owner's subscription quota one answer call uses.
export const perDocumentMaxChars = 40_000;
export const groundingBudgetChars = 80_000;

/**
 * Used when the selection call fails or names nothing: the app's foundation doc (what the
 * app is and its main screens) and the preset overview cover the broadest questions, and
 * the table of contents still tells Claude what else exists.
 */
export const fallbackDocumentIds: readonly string[] = [
  "audiflow/docs/fr/01-app-foundation",
  "audiflow-preset/docs/overview",
];

export function fallbackSelection(documents: readonly GroundingDocument[]): string[] {
  const known = new Set(documents.map(documentId));
  const ids = fallbackDocumentIds.filter((id) => known.has(id));
  const first = documents[0];
  if (ids.length === 0 && first) return [documentId(first)];
  return ids;
}

export interface DocumentLimits {
  perDocumentMaxChars: number;
  budgetChars: number;
}

/**
 * The selected documents in the order Claude ranked them, each cut to the per-document cap.
 * A document that would go over the total budget is left out (a later, shorter one may
 * still fit), so the most relevant document is always sent whole.
 */
export function fitDocuments(
  documents: readonly GroundingDocument[],
  ids: readonly string[],
  limits: DocumentLimits = { perDocumentMaxChars, budgetChars: groundingBudgetChars },
): GroundingDocument[] {
  const byId = new Map(documents.map((document) => [documentId(document), document]));
  const selected: GroundingDocument[] = [];
  let used = 0;
  for (const id of ids) {
    const document = byId.get(id);
    if (!document) continue;
    const text = document.text.slice(0, limits.perDocumentMaxChars);
    if (limits.budgetChars < used + text.length) continue;
    selected.push({ ...document, text });
    used += text.length;
  }
  return selected;
}
