import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli.ts";
import { defaultDataDir, defaultMaxClaudeCallsPerRun } from "../src/config.ts";

describe("parseArgs", () => {
  it("parses run with the default cap and an override", () => {
    expect(parseArgs(["run"])).toEqual({
      dataDir: defaultDataDir,
      command: { name: "run", maxCalls: defaultMaxClaudeCallsPerRun, dryRun: false },
    });
    expect(parseArgs(["run", "--max-calls", "2", "--dry-run"]).command).toEqual({
      name: "run",
      maxCalls: 2,
      dryRun: true,
    });
  });

  it("parses the draft and failure commands", () => {
    expect(parseArgs(["--data-dir", "/tmp/x", "drafts", "list"])).toEqual({
      dataDir: "/tmp/x",
      command: { name: "drafts-list", pendingOnly: false },
    });
    expect(parseArgs(["drafts", "post", "12", "--stdin"]).command).toEqual({
      name: "drafts-post",
      number: 12,
      fromStdin: true,
    });
    expect(parseArgs(["drafts", "discard", "3"]).command).toEqual({
      name: "drafts-discard",
      number: 3,
    });
    expect(parseArgs(["failures", "clear", "3"]).command).toEqual({
      name: "failures-clear",
      number: 3,
    });
  });

  it.each([
    [["run", "--max-calls", "0"]],
    [["run", "--max-calls"]],
    [["run", "--force"]],
    [["drafts", "post", "12abc"]],
    [["drafts", "post"]],
    [["drafts", "list", "5"]],
    [["drafts", "remove", "5"]],
    [["failures", "clear"]],
    [["unknown"]],
    [[]],
  ])("rejects %j", (argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});
