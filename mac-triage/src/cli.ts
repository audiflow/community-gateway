#!/usr/bin/env node
import { ClaudeCliTriager, claudeEnvironment } from "./claude.ts";
import {
  claudeCallsPerPost,
  communityRepository,
  dataPaths,
  defaultDataDir,
  defaultMaxClaudeCallsPerRun,
} from "./config.ts";
import { discardDraft, postDraft } from "./draft-commands.ts";
import { DraftStore } from "./drafts.ts";
import { FailureStore } from "./failures.ts";
import { GhCliGitHub } from "./github.ts";
import { DiskCachedGrounding } from "./grounding.ts";
import { errorMessage } from "./json.ts";
import { acquireLock, processIsAlive } from "./lock.ts";
import { OsascriptNotifier } from "./notify.ts";
import { SpawnRunner } from "./runner.ts";
import { type LogEvent, postFromInput, runTriage, triageOne } from "./triage-run.ts";

const usage = `Usage: node mac-triage/src/cli.ts [--data-dir <dir>] <command>

Commands:
  run [--max-calls <n>] [--dry-run]   Triage unprocessed discussions (what launchd runs);
                                      <n> counts claude -p calls, two per discussion
  triage <number> --dry-run           Triage one discussion and print the result, whatever
                                      its labels; writes nothing
  triage --stdin --dry-run            The same for a post read from stdin as JSON
                                      {"title": "...", "body": "..."}
  drafts list [--pending]             Print drafts as JSON (read only)
  drafts post <number> [--stdin]      Post a draft as a reviewed comment; --stdin replaces its text
  drafts discard <number>             Mark a draft discarded (nothing is written to GitHub)
  failures list                       Print failure records as JSON
  failures clear <number>             Forget failures so the discussion is retried
`;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export type Command =
  | { name: "run"; maxCalls: number; dryRun: boolean }
  | { name: "triage"; source: TriageSource }
  | { name: "drafts-list"; pendingOnly: boolean }
  | { name: "drafts-post"; number: number; fromStdin: boolean }
  | { name: "drafts-discard"; number: number }
  | { name: "failures-list" }
  | { name: "failures-clear"; number: number };

/** Where the `triage` command's post comes from. */
export type TriageSource = { kind: "discussion"; number: number } | { kind: "stdin" };

export interface ParsedArgs {
  dataDir: string;
  command: Command;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const args = [...argv];
  let dataDir = defaultDataDir;
  const dataDirIndex = args.indexOf("--data-dir");
  if (dataDirIndex !== -1) {
    const value = args[dataDirIndex + 1];
    if (value === undefined) throw new UsageError("--data-dir needs a directory");
    dataDir = value;
    args.splice(dataDirIndex, 2);
  }
  const [group, ...rest] = args;
  const flags = new Set(rest.filter((arg) => arg.startsWith("--")));
  const positional = rest.filter((arg) => !arg.startsWith("--"));
  switch (group) {
    case "run": {
      const index = rest.indexOf("--max-calls");
      let maxCalls = defaultMaxClaudeCallsPerRun;
      if (index !== -1) {
        maxCalls = positiveInteger(rest[index + 1], "--max-calls");
        positional.splice(positional.indexOf(rest[index + 1] ?? ""), 1);
        // Below one post's worth of calls nothing could ever be triaged.
        if (maxCalls < claudeCallsPerPost) {
          throw new UsageError(`--max-calls must be at least ${claudeCallsPerPost}`);
        }
      }
      expectOnly(flags, ["--max-calls", "--dry-run"]);
      expectCount(positional, 0);
      return { dataDir, command: { name: "run", maxCalls, dryRun: flags.has("--dry-run") } };
    }
    case "triage": {
      const [numberArg, ...extra] = positional;
      expectOnly(flags, ["--dry-run", "--stdin"]);
      expectCount(extra, 0);
      // Only the dry run exists: posting without the run's skip rules could answer a post
      // twice or answer the team's own announcement.
      if (!flags.has("--dry-run")) throw new UsageError("triage needs --dry-run");
      if (flags.has("--stdin")) {
        expectCount(numberArg === undefined ? [] : [numberArg], 0);
        return { dataDir, command: { name: "triage", source: { kind: "stdin" } } };
      }
      const number = positiveInteger(numberArg, "number");
      return { dataDir, command: { name: "triage", source: { kind: "discussion", number } } };
    }
    case "drafts": {
      const [action, numberArg, ...extra] = positional;
      expectCount(extra, 0);
      if (action === "list") {
        expectOnly(flags, ["--pending"]);
        expectCount(numberArg === undefined ? [] : [numberArg], 0);
        return { dataDir, command: { name: "drafts-list", pendingOnly: flags.has("--pending") } };
      }
      if (action === "post") {
        expectOnly(flags, ["--stdin"]);
        const number = positiveInteger(numberArg, "draft number");
        return {
          dataDir,
          command: { name: "drafts-post", number, fromStdin: flags.has("--stdin") },
        };
      }
      if (action === "discard") {
        expectOnly(flags, []);
        return {
          dataDir,
          command: { name: "drafts-discard", number: positiveInteger(numberArg, "draft number") },
        };
      }
      throw new UsageError(`Unknown drafts command ${String(action)}`);
    }
    case "failures": {
      const [action, numberArg, ...extra] = positional;
      expectOnly(flags, []);
      expectCount(extra, 0);
      if (action === "list" && numberArg === undefined) {
        return { dataDir, command: { name: "failures-list" } };
      }
      if (action === "clear") {
        return {
          dataDir,
          command: { name: "failures-clear", number: positiveInteger(numberArg, "number") },
        };
      }
      throw new UsageError(`Unknown failures command ${String(action)}`);
    }
    default:
      throw new UsageError(`Unknown command ${String(group)}`);
  }
}

function positiveInteger(value: string | undefined, what: string): number {
  if (value === undefined || !/^[1-9]\d{0,9}$/.test(value)) {
    throw new UsageError(`${what} must be a positive integer`);
  }
  return Number(value);
}

function expectOnly(flags: ReadonlySet<string>, allowed: readonly string[]): void {
  for (const flag of flags) {
    if (!allowed.includes(flag)) throw new UsageError(`Unknown option ${flag}`);
  }
}

function expectCount(values: readonly string[], count: number): void {
  if (values.length !== count) throw new UsageError(`Unexpected argument ${String(values[count])}`);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function logLine(event: LogEvent): void {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

async function main(argv: readonly string[]): Promise<number> {
  const { dataDir, command } = parseArgs(argv);
  const paths = dataPaths(dataDir);
  const runner = new SpawnRunner();
  const github = new GhCliGitHub(runner, communityRepository);
  const drafts = new DraftStore(paths.drafts);
  const failures = new FailureStore(paths.failures);
  const triager = () => new ClaudeCliTriager(runner, { env: claudeEnvironment(process.env) });
  const grounding = () =>
    new DiskCachedGrounding({
      cachePath: paths.groundingCache,
      now: () => Date.now(),
      log: (message) => logLine({ event: "grounding", message }),
    });
  switch (command.name) {
    case "run": {
      const lock = acquireLock(paths.lock, {
        now: Date.now(),
        pid: process.pid,
        isAlive: processIsAlive,
      });
      if (!lock) {
        logLine({ event: "skipped_run", reason: "another run holds the lock" });
        return 0;
      }
      try {
        const report = await runTriage(
          {
            github,
            triager: triager(),
            grounding: grounding(),
            drafts,
            failures,
            notifier: new OsascriptNotifier(runner),
            now: () => new Date(),
            log: logLine,
          },
          { maxClaudeCalls: command.maxCalls, dryRun: command.dryRun },
        );
        if (command.dryRun) print(report);
        else {
          logLine({
            event: "run_done",
            claudeCalls: report.claudeCalls,
            posted: report.posted.join(","),
            drafted: report.drafted.join(","),
            failed: report.failed.map((f) => f.number).join(","),
            deferred: report.deferred.join(","),
          });
        }
        return 0;
      } finally {
        lock.release();
      }
    }
    case "triage": {
      // No lock: nothing is written, so a concurrent launchd run is not disturbed.
      const outcome = await triageOne(
        {
          github,
          triager: triager(),
          grounding: grounding(),
          log: logLine,
        },
        command.source.kind === "stdin"
          ? postFromInput(await readStdin())
          : await github.getDiscussion(command.source.number),
      );
      print({
        number: outcome.number,
        documents: outcome.documents,
        selectionFallback: outcome.selectionFallback,
        kind: outcome.triage.kind,
        confidence: outcome.triage.confidence,
        language: outcome.triage.language,
        decision: outcome.decision,
        duplicateOf: outcome.triage.duplicateOf,
        reply: outcome.triage.reply,
      });
      return 0;
    }
    case "drafts-list": {
      const all = await drafts.list();
      print(command.pendingOnly ? all.filter((d) => d.status === "pending") : all);
      return 0;
    }
    case "drafts-post": {
      const replacement = command.fromStdin ? await readStdin() : undefined;
      print(await postDraft(drafts, github, command.number, replacement, new Date()));
      return 0;
    }
    case "drafts-discard":
      print(await discardDraft(drafts, command.number, new Date()));
      return 0;
    case "failures-list":
      print(await failures.load());
      return 0;
    case "failures-clear":
      print({ cleared: await failures.clear(command.number) });
      return 0;
  }
}

// Only when run as a program, so tests can import parseArgs.
if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${errorMessage(error)}\n`);
      if (error instanceof UsageError) process.stderr.write(usage);
      process.exitCode = error instanceof UsageError ? 2 : 1;
    },
  );
}
