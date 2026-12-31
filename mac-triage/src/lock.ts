import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { staleLockMs } from "./config.ts";
import { asInteger, asRecord, parseJson } from "./json.ts";

export interface RunLock {
  release(): void;
}

export interface LockOptions {
  now: number;
  /** Whether a process with this id still runs; tests pass a fake. */
  isAlive: (pid: number) => boolean;
  pid: number;
}

/**
 * Takes the run lock, or returns undefined when another run holds it. launchd does not
 * start a job twice, but a run typed by hand (or a slow run overlapping the next one when
 * the Mac wakes) could, and two runs would triage and post the same discussion twice.
 * A lock whose process is gone, or that is older than `staleLockMs`, is taken over.
 */
export function acquireLock(path: string, options: LockOptions): RunLock | undefined {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, JSON.stringify({ pid: options.pid, startedAt: options.now }));
      closeSync(fd);
      return { release: () => releaseLock(path, options.pid) };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    if (!isStale(path, options)) return undefined;
    unlinkIfPresent(path);
  }
  return undefined;
}

function isStale(path: string, options: LockOptions): boolean {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    // Removed between our open and read: the holder just finished.
    return true;
  }
  const record = asRecord(parseJson(text));
  const pid = asInteger(record?.pid);
  const startedAt = asInteger(record?.startedAt);
  if (pid === undefined || startedAt === undefined) return true;
  if (staleLockMs < options.now - startedAt) return true;
  return !options.isAlive(pid);
}

function releaseLock(path: string, pid: number): void {
  // Only our own lock: a run that outlived staleLockMs may have lost it to another run.
  try {
    const pidInFile = asInteger(asRecord(parseJson(readFileSync(path, "utf8")))?.pid);
    if (pidInFile === pid) unlinkSync(path);
  } catch {
    // Already gone.
  }
}

function unlinkIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Another run took it over first; the next open decides.
  }
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}
