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

  it("parses triage only as a dry run", () => {
    expect(parseArgs(["triage", "4", "--dry-run"]).command).toEqual({
      name: "triage",
      source: { kind: "discussion", number: 4 },
    });
    expect(parseArgs(["triage", "--stdin", "--dry-run"]).command).toEqual({
      name: "triage",
      source: { kind: "stdin" },
    });
    expect(() => parseArgs(["triage", "4"])).toThrow("--dry-run");
    expect(() => parseArgs(["triage", "--stdin"])).toThrow("--dry-run");
    expect(() => parseArgs(["triage", "4", "--stdin", "--dry-run"])).toThrow();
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
    // One post takes two calls, so a cap of one could never triage anything.
    [["run", "--max-calls", "1"]],
    [["triage", "--dry-run"]],
    [["triage", "4", "5", "--dry-run"]],
    [["triage", "4", "--dry-run", "--post"]],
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
