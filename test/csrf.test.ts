import { describe, expect, it } from "vitest";
import { CsrfTokens } from "../src/admin/csrf";

const key = "csrf-test-key-0123456789abcdef0123456789";
const now = Date.UTC(2026, 11, 31, 12);

describe("CsrfTokens", () => {
  it("accepts a fresh token for the same identity", async () => {
    const tokens = new CsrfTokens(key);
    const token = await tokens.issue("owner@example.com", now);
    expect(await tokens.check(token, "owner@example.com", now + 60_000)).toBe(true);
  });

  it("refuses a token for another identity or from another key", async () => {
    const token = await new CsrfTokens(key).issue("owner@example.com", now);
    expect(await new CsrfTokens(key).check(token, "someone@example.com", now)).toBe(false);
    expect(await new CsrfTokens(`${key}x`).check(token, "owner@example.com", now)).toBe(false);
  });

  it("refuses expired, future and malformed tokens", async () => {
    const tokens = new CsrfTokens(key);
    const token = await tokens.issue("owner@example.com", now);
    expect(await tokens.check(token, "owner@example.com", now + 3 * 60 * 60 * 1000)).toBe(false);
    expect(await tokens.check(token, "owner@example.com", now - 5 * 60 * 1000)).toBe(false);
    const [issuedAt, mac] = token.split(".");
    expect(await tokens.check(`${Number(issuedAt) + 1}.${mac}`, "owner@example.com", now)).toBe(
      false,
    );
    expect(await tokens.check("", "owner@example.com", now)).toBe(false);
    expect(await tokens.check("123.%%%", "owner@example.com", now)).toBe(false);
  });
});
