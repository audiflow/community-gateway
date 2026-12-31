import { describe, expect, it } from "vitest";
import { maxAttemptsPerDiscussion, processedLabel, retryBackoffBaseMs } from "../src/config.ts";
import { selectDiscussions } from "../src/selection.ts";
import { discussion } from "./fakes.ts";

const now = Date.parse("2026-12-31T00:00:00Z");

describe("selectDiscussions", () => {
  it("picks form posts and posts made on GitHub, newest first", () => {
    const form = discussion({ number: 3 });
    const direct = discussion({ number: 7, authorLogin: "someone", authorAssociation: "NONE" });
    const result = selectDiscussions([form, direct], {}, now);
    expect(result.candidates.map((d) => d.number)).toEqual([7, 3]);
    expect(result.skipped).toEqual([]);
  });

  it.each([
    ["processed", { labels: ["kind:other", processedLabel] }],
    ["closed", { closed: true }],
    ["locked", { locked: true }],
    ["answered", { isAnswered: true }],
    ["by_team", { authorAssociation: "OWNER" }],
    ["by_team", { authorAssociation: "MEMBER" }],
    ["team_replied", { comments: [{ authorLogin: "owner", authorAssociation: "COLLABORATOR" }] }],
  ] as const)("skips %s", (reason, overrides) => {
    const result = selectDiscussions([discussion(overrides)], {}, now);
    expect(result.candidates).toEqual([]);
    expect(result.skipped).toEqual([{ number: 1, reason }]);
  });

  it("still picks a discussion whose comments are only from the public", () => {
    const d = discussion({ comments: [{ authorLogin: "x", authorAssociation: "NONE" }] });
    expect(selectDiscussions([d], {}, now).candidates).toHaveLength(1);
  });

  it("waits out the backoff, then retries, then gives up", () => {
    const record = (attempts: number, ago: number) => ({
      "1": { attempts, lastAttemptAt: now - ago, lastError: "x", gaveUpNotified: false },
    });
    const d = [discussion()];
    expect(selectDiscussions(d, record(1, retryBackoffBaseMs - 1), now).skipped).toEqual([
      { number: 1, reason: "backoff" },
    ]);
    expect(selectDiscussions(d, record(1, retryBackoffBaseMs), now).candidates).toHaveLength(1);
    expect(selectDiscussions(d, record(2, retryBackoffBaseMs), now).skipped).toEqual([
      { number: 1, reason: "backoff" },
    ]);
    expect(
      selectDiscussions(d, record(maxAttemptsPerDiscussion, 10 * retryBackoffBaseMs), now).skipped,
    ).toEqual([{ number: 1, reason: "retry_cap" }]);
  });
});
