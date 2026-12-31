import { describe, expect, it } from "vitest";
import { CommandTimeoutError, SpawnRunner } from "../src/runner.ts";

// Runs this Node binary as the child: real process handling, nothing outside the machine.
const node = process.execPath;

describe("SpawnRunner", () => {
  it("passes stdin through without a shell and collects output and the exit code", async () => {
    const script =
      "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(s);process.stderr.write('e');process.exit(3)})";
    const text = "$(whoami) `id` 'quoted'";
    const result = await new SpawnRunner().run(node, ["-e", script], { input: text });
    expect(result).toEqual({ exitCode: 3, stdout: text, stderr: "e" });
  });

  it("replaces the environment when one is given", async () => {
    const script = "process.stdout.write(String(process.env.ANTHROPIC_API_KEY))";
    const result = await new SpawnRunner().run(node, ["-e", script], { env: { ONLY: "1" } });
    expect(result.stdout).toBe("undefined");
  });

  it("kills a command that runs past its timeout", async () => {
    const run = new SpawnRunner().run(node, ["-e", "setTimeout(() => {}, 10000)"], {
      timeoutMs: 100,
    });
    await expect(run).rejects.toBeInstanceOf(CommandTimeoutError);
  });
});
