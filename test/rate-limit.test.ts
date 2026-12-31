import { describe, expect, it } from "vitest";
import { createIpHasher, sha256Hex } from "../src/rate-limit/ip-hash";
import { decideRateLimit, longestWindowMs, rateLimitWindows } from "../src/rate-limit/rate-limit";

const minute = 60_000;
const now = 1_800_000_000_000;
const windows = [
  { durationMs: 60 * minute, maxAttempts: 2 },
  { durationMs: 24 * 60 * minute, maxAttempts: 3 },
];

describe("decideRateLimit", () => {
  it("allows while every window has room", () => {
    expect(decideRateLimit([], now, windows)).toEqual({ allowed: true });
    expect(decideRateLimit([now - minute], now, windows)).toEqual({ allowed: true });
  });

  it("blocks a burst until the oldest attempt in the window ages out", () => {
    const decision = decideRateLimit([now - 10 * minute, now - 5 * minute], now, windows);
    expect(decision).toEqual({ allowed: false, retryAfterSeconds: 50 * 60 });
  });

  it("ignores attempts outside the window", () => {
    expect(decideRateLimit([now - 61 * minute, now - minute], now, windows)).toEqual({
      allowed: true,
    });
  });

  it("applies the daily window to a slow drip", () => {
    const attempts = [now - 20 * 60 * minute, now - 10 * 60 * minute, now - 2 * 60 * minute];
    expect(decideRateLimit(attempts, now, windows)).toEqual({
      allowed: false,
      retryAfterSeconds: 4 * 60 * 60,
    });
  });

  it("defaults to the production windows", () => {
    expect(longestWindowMs(rateLimitWindows)).toBe(24 * 60 * minute);
    const burst = Array.from({ length: 5 }, (_, i) => now - i * minute);
    expect(decideRateLimit(burst, now).allowed).toBe(false);
  });
});

describe("createIpHasher", () => {
  it("hashes the salted address, never returning the IP", async () => {
    const hash = await createIpHasher("pepper")("203.0.113.7");
    expect(hash).toBe(await sha256Hex("pepper:203.0.113.7"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(await createIpHasher("other")("203.0.113.7"));
  });

  it("refuses to run without a salt", () => {
    expect(() => createIpHasher(undefined)).toThrow(/IP_HASH_SALT/);
  });
});
