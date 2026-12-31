import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type Confidence, confidences, type TriageKind, triageKinds } from "../../src/ai/triage.ts";
import { isLocale, type Locale } from "../../src/domain.ts";
import { isNotFound, readFileIfExists, writeFileAtomic } from "./files.ts";
import { asInteger, asRecord, asString, parseJson } from "./json.ts";

export const draftStatuses = ["pending", "posted", "discarded"] as const;
export type DraftStatus = (typeof draftStatuses)[number];

/** A reply waiting for the owner. `title` is untrusted public text; `reply` is sanitised. */
export interface Draft {
  number: number;
  discussionId: string;
  url: string;
  title: string;
  kind: TriageKind;
  confidence: Confidence;
  language: Locale;
  reply: string;
  duplicateOf: number | null;
  createdAt: string;
  status: DraftStatus;
  /** When it was posted or discarded. */
  decidedAt: string | null;
  commentUrl: string | null;
}

export class DraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DraftError";
  }
}

/** One JSON file per discussion number in the drafts directory. */
export class DraftStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Writes a new pending draft; a draft the owner already decided on is never replaced. */
  async savePending(draft: Draft): Promise<void> {
    const existing = await this.get(draft.number);
    if (existing && existing.status !== "pending") {
      throw new DraftError(`Draft #${draft.number} is already ${existing.status}`);
    }
    await this.write({ ...draft, status: "pending", decidedAt: null, commentUrl: null });
  }

  async get(number: number): Promise<Draft | undefined> {
    const text = await readFileIfExists(this.pathFor(number));
    if (text === undefined) return undefined;
    return parseDraft(text, `${number}.json`);
  }

  async list(): Promise<Draft[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    const drafts: Draft[] = [];
    for (const name of names) {
      const match = /^(\d+)\.json$/.exec(name);
      if (!match) continue;
      const draft = await this.get(Number(match[1]));
      if (draft) drafts.push(draft);
    }
    return drafts.sort((a, b) => a.number - b.number);
  }

  async markPosted(number: number, commentUrl: string, at: Date): Promise<Draft> {
    const draft = await this.pending(number);
    const posted: Draft = { ...draft, status: "posted", decidedAt: at.toISOString(), commentUrl };
    await this.write(posted);
    return posted;
  }

  async markDiscarded(number: number, at: Date): Promise<Draft> {
    const draft = await this.pending(number);
    const discarded: Draft = { ...draft, status: "discarded", decidedAt: at.toISOString() };
    await this.write(discarded);
    return discarded;
  }

  /** The draft, which must still be pending. */
  async pending(number: number): Promise<Draft> {
    const draft = await this.get(number);
    if (!draft) throw new DraftError(`No draft for discussion #${number}`);
    if (draft.status !== "pending") {
      throw new DraftError(`Draft #${number} is already ${draft.status}`);
    }
    return draft;
  }

  private write(draft: Draft): Promise<void> {
    return writeFileAtomic(this.pathFor(draft.number), `${JSON.stringify(draft, null, 2)}\n`);
  }

  private pathFor(number: number): string {
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new DraftError(`Bad discussion number ${number}`);
    }
    return join(this.dir, `${number}.json`);
  }
}

/** Draft files can be edited by hand, so they are checked like any other input. */
export function parseDraft(text: string, name: string): Draft {
  const record = asRecord(parseJson(text));
  if (!record) throw new DraftError(`${name} is not a JSON object`);
  const number = asInteger(record.number);
  const discussionId = asString(record.discussionId);
  const url = asString(record.url);
  const title = asString(record.title);
  const kind = asString(record.kind);
  const confidence = asString(record.confidence);
  const language = asString(record.language);
  const reply = asString(record.reply);
  const createdAt = asString(record.createdAt);
  const status = asString(record.status);
  if (
    number === undefined ||
    discussionId === undefined ||
    url === undefined ||
    title === undefined ||
    reply === undefined ||
    createdAt === undefined
  ) {
    throw new DraftError(`${name} is missing a field`);
  }
  if (kind === undefined || !isTriageKind(kind)) throw new DraftError(`${name}: bad kind`);
  if (confidence === undefined || !isConfidence(confidence)) {
    throw new DraftError(`${name}: bad confidence`);
  }
  if (language === undefined || !isLocale(language)) throw new DraftError(`${name}: bad language`);
  if (status === undefined || !isDraftStatus(status)) throw new DraftError(`${name}: bad status`);
  return {
    number,
    discussionId,
    url,
    title,
    kind,
    confidence,
    language,
    reply,
    duplicateOf: asInteger(record.duplicateOf) ?? null,
    createdAt,
    status,
    decidedAt: asString(record.decidedAt) ?? null,
    commentUrl: asString(record.commentUrl) ?? null,
  };
}

function isTriageKind(value: string): value is TriageKind {
  return (triageKinds as readonly string[]).includes(value);
}

function isConfidence(value: string): value is Confidence {
  return (confidences as readonly string[]).includes(value);
}

function isDraftStatus(value: string): value is DraftStatus {
  return (draftStatuses as readonly string[]).includes(value);
}
