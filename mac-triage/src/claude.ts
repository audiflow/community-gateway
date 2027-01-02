import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Triage } from "../../src/ai/triage.ts";
import { claudeTimeoutMs } from "./config.ts";
import {
  parseSelection,
  parseTriage,
  readClaudeEnvelope,
  type SelectionInput,
  selectionPrompt,
  selectionSchema,
  selectionSystemPrompt,
  systemPrompt,
  TriageError,
  type TriageInput,
  triageSchema,
  userPrompt,
} from "./prompt.ts";
import type { CommandRunner } from "./runner.ts";

/** Picks the documents, then classifies the post and writes the reply; tests use a fake. */
export interface Triager {
  /** Document ids from the table of contents, most relevant first; may be empty. */
  selectDocuments(input: SelectionInput): Promise<string[]>;
  triage(input: TriageInput): Promise<Triage>;
}

/** What differs between the two calls; every safety flag is shared. */
export interface ClaudeTask {
  schema: Readonly<Record<string, unknown>>;
  systemPrompt: string;
}

export const answerTask: ClaudeTask = { schema: triageSchema, systemPrompt };

export const triageModel = "sonnet";

/**
 * The `claude -p` flags, each chosen so the poster's text can only ever be read:
 * - `--tools ""`: no built-in tools (no Bash, Read, WebFetch), so an injected post has
 *   nothing to call.
 * - `--strict-mcp-config` with no `--mcp-config`: no MCP server is loaded.
 * - `--setting-sources project` from an empty temporary directory: user settings (hooks,
 *   plugins, permissions) are not read, and the empty directory has no project settings.
 *   `--bare` would do this too but accepts only ANTHROPIC_API_KEY, not the subscription.
 * - `--safe-mode`: CLAUDE.md, skills, plugins, hooks and custom agents stay off.
 * - `--disable-slash-commands`: text that looks like a command is not run as one.
 * - `--no-session-persistence`: poster text is not kept in ~/.claude transcripts.
 * - `--max-turns 2`: the structured output arrives as a second turn (the schema is
 *   answered through a built-in output tool), so 1 would fail every call.
 * - `--effort low`: classification and a short reply need little thinking and quota.
 * - `--output-format json` with `--json-schema`: one result envelope with the structured
 *   output, validated again by `parseSelection` or `parseTriage`.
 * - `--system-prompt`: replaces Claude Code's own prompt, so the model only does its task.
 * The prompt itself goes on stdin, never into argv.
 */
export function claudeArgs(task: ClaudeTask, model: string = triageModel): string[] {
  return [
    "-p",
    "--model",
    model,
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "project",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--max-turns",
    "2",
    "--effort",
    "low",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(task.schema),
    "--system-prompt",
    task.systemPrompt,
  ];
}

/** Variables `claude` needs to find its login; nothing else from the job's environment. */
const passedVariables = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "SHELL"] as const;

/**
 * Drops everything else, ANTHROPIC_API_KEY in particular: with it set, `claude` would bill
 * the API instead of using the owner's subscription. GitHub tokens are not its business.
 */
export function claudeEnvironment(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of passedVariables) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export class ClaudeCliTriager implements Triager {
  private readonly runner: CommandRunner;
  private readonly claudePath: string;
  private readonly env: Record<string, string>;

  constructor(
    runner: CommandRunner,
    options: { claudePath?: string; env: Record<string, string> },
  ) {
    this.runner = runner;
    this.claudePath = options.claudePath ?? "claude";
    this.env = options.env;
  }

  async selectDocuments(input: SelectionInput): Promise<string[]> {
    const ids = input.contents.map((entry) => entry.id);
    const output = await this.run(
      { schema: selectionSchema(ids, input.maxDocuments), systemPrompt: selectionSystemPrompt },
      selectionPrompt(input),
    );
    return parseSelection(output, ids, input.maxDocuments);
  }

  async triage(input: TriageInput): Promise<Triage> {
    const output = await this.run(answerTask, userPrompt(input));
    return parseTriage(output, input.candidates);
  }

  /** One hardened `claude -p` invocation; returns the structured output, unvalidated. */
  private async run(task: ClaudeTask, prompt: string): Promise<unknown> {
    // An empty working directory: nothing for Claude Code to discover or trust.
    const cwd = await mkdtemp(join(tmpdir(), "audiflow-triage-"));
    try {
      const result = await this.runner.run(this.claudePath, claudeArgs(task), {
        input: prompt,
        cwd,
        env: this.env,
        timeoutMs: claudeTimeoutMs,
      });
      if (result.exitCode !== 0) {
        // stderr can echo the prompt; only its first line is kept for the failure record.
        const firstLine = result.stderr.trim().split("\n")[0]?.slice(0, 200) ?? "";
        throw new TriageError(`claude exited ${result.exitCode}: ${firstLine}`);
      }
      return readClaudeEnvelope(result.stdout);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
