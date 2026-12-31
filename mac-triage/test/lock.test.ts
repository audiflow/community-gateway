import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { staleLockMs } from "../src/config.ts";
import { acquireLock } from "../src/lock.ts";
import { useTempDir } from "./temp.ts";

const tempDir = useTempDir();
const now = 1_000_000_000;

describe("acquireLock", () => {
  it("lets only one run hold the lock until it is released", async () => {
    const path = join(await tempDir(), "run.lock");
    const alive = () => true;
    const first = acquireLock(path, { now, pid: 100, isAlive: alive });
    expect(first).toBeDefined();
    expect(acquireLock(path, { now, pid: 200, isAlive: alive })).toBeUndefined();
    first?.release();
    expect(existsSync(path)).toBe(false);
    expect(acquireLock(path, { now, pid: 200, isAlive: alive })).toBeDefined();
  });

  it("takes over a lock whose process is gone", async () => {
    const path = join(await tempDir(), "run.lock");
    acquireLock(path, { now, pid: 100, isAlive: () => true });
    const lock = acquireLock(path, { now, pid: 200, isAlive: (pid) => pid !== 100 });
    expect(lock).toBeDefined();
  });

  it("takes over a lock older than the stale limit", async () => {
    const path = join(await tempDir(), "run.lock");
    acquireLock(path, { now, pid: 100, isAlive: () => true });
    const later = now + staleLockMs + 1;
    expect(acquireLock(path, { now: later, pid: 200, isAlive: () => true })).toBeDefined();
  });

  it("takes over an unreadable lock file", async () => {
    const path = join(await tempDir(), "run.lock");
    writeFileSync(path, "garbage");
    expect(acquireLock(path, { now, pid: 200, isAlive: () => true })).toBeDefined();
  });

  it("does not remove a lock another run took over", async () => {
    const path = join(await tempDir(), "run.lock");
    const old = acquireLock(path, { now, pid: 100, isAlive: () => true });
    acquireLock(path, { now: now + staleLockMs + 1, pid: 200, isAlive: () => true });
    old?.release();
    expect(existsSync(path)).toBe(true);
  });
});
