import { maxAttemptsPerDiscussion, retryBackoffBaseMs } from "./config.ts";
import { readFileIfExists, writeFileAtomic } from "./files.ts";
import { asBoolean, asInteger, asRecord, asString, parseJson } from "./json.ts";

/** Failed attempts at one discussion; cleared when it is finally handled. */
export interface FailureRecord {
  attempts: number;
  lastAttemptAt: number;
  lastError: string;
  /** True once the give-up notification was sent, so it is sent only once. */
  gaveUpNotified: boolean;
}

export type RetryDecision = "retry" | "wait" | "give_up";

const maxErrorLength = 500;

export function retryDecision(record: FailureRecord, now: number): RetryDecision {
  if (maxAttemptsPerDiscussion <= record.attempts) return "give_up";
  const backoff = retryBackoffBaseMs * 2 ** (record.attempts - 1);
  return now < record.lastAttemptAt + backoff ? "wait" : "retry";
}

/** Failure records keyed by discussion number, in one JSON file. */
export class FailureStore {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async load(): Promise<Record<string, FailureRecord>> {
    const text = await readFileIfExists(this.path);
    if (text === undefined) return {};
    const parsed = asRecord(parseJson(text));
    if (!parsed) throw new Error(`${this.path} is not a JSON object; fix or delete it`);
    const records: Record<string, FailureRecord> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const record = asRecord(value);
      const attempts = asInteger(record?.attempts);
      const lastAttemptAt = asInteger(record?.lastAttemptAt);
      if (!/^\d+$/.test(key) || attempts === undefined || lastAttemptAt === undefined) continue;
      records[key] = {
        attempts,
        lastAttemptAt,
        lastError: asString(record?.lastError) ?? "",
        gaveUpNotified: asBoolean(record?.gaveUpNotified) ?? false,
      };
    }
    return records;
  }

  /** Counts one more failed attempt and returns the updated record. */
  async record(number: number, error: string, now: number): Promise<FailureRecord> {
    const records = await this.load();
    const previous = records[String(number)];
    const next: FailureRecord = {
      attempts: (previous?.attempts ?? 0) + 1,
      lastAttemptAt: now,
      lastError: error.slice(0, maxErrorLength),
      gaveUpNotified: previous?.gaveUpNotified ?? false,
    };
    records[String(number)] = next;
    await this.save(records);
    return next;
  }

  async markGaveUpNotified(number: number): Promise<void> {
    const records = await this.load();
    const record = records[String(number)];
    if (!record) return;
    records[String(number)] = { ...record, gaveUpNotified: true };
    await this.save(records);
  }

  /** Returns whether there was a record to clear. */
  async clear(number: number): Promise<boolean> {
    const records = await this.load();
    if (!(String(number) in records)) return false;
    delete records[String(number)];
    await this.save(records);
    return true;
  }

  private save(records: Readonly<Record<string, FailureRecord>>): Promise<void> {
    return writeFileAtomic(this.path, `${JSON.stringify(records, null, 2)}\n`);
  }
}
