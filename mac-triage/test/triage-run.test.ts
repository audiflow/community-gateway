import { describe, expect, it } from "vitest";
import { aiAnswerLabels } from "../../src/ai/reply-text.ts";
import { confidences, type Triage, triageKinds } from "../../src/ai/triage.ts";
import {
  aiAnsweredLabel,
  dataPaths,
  kindLabels,
  maxAttemptsPerDiscussion,
  processedLabel,
  retryBackoffBaseMs,
} from "../src/config.ts";
import { DraftStore } from "../src/drafts.ts";
import { FailureStore } from "../src/failures.ts";
import type { TriageInput } from "../src/prompt.ts";
import { type LogEvent, type RunDependencies, runTriage } from "../src/triage-run.ts";
import {
  discussion,
  FakeGitHub,
  FakeGrounding,
  FakeNotifier,
  FakeTriager,
  triage,
} from "./fakes.ts";
import { useTempDir } from "./temp.ts";

const tempDir = useTempDir();

async function setup(answer: (input: TriageInput) => Triage = () => triage()) {
  const paths = dataPaths(await tempDir());
  let clock = Date.parse("2026-12-31T00:00:00Z");
  const logs: LogEvent[] = [];
  const deps = {
    github: new FakeGitHub(),
    triager: new FakeTriager(answer),
    grounding: new FakeGrounding(),
    drafts: new DraftStore(paths.drafts),
    failures: new FailureStore(paths.failures),
    notifier: new FakeNotifier(),
    now: () => new Date(clock),
    log: (event: LogEvent) => logs.push(event),
  } satisfies RunDependencies;
  return {
    deps,
    logs,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const options = { maxClaudeCalls: 5, dryRun: false };

describe("runTriage", () => {
  it("posts a high-confidence usage answer with the AI label, then labels it", async () => {
    const { deps } = await setup();
    deps.github.discussions = [discussion()];
    const report = await runTriage(deps, options);
    expect(report.posted).toEqual([1]);
    expect(deps.github.comments).toHaveLength(1);
    expect(deps.github.comments[0]?.body.startsWith(aiAnswerLabels.en)).toBe(true);
    expect(deps.github.labels).toEqual([
      { discussionId: "D_1", labels: [processedLabel, kindLabels.usage_question, aiAnsweredLabel] },
    ]);
    expect(await deps.drafts.list()).toEqual([]);
    expect(deps.notifier.sent).toEqual([]);
  });

  // Every kind against every confidence: only a high-confidence usage question posts now.
  const table = triageKinds.flatMap((kind) =>
    confidences.map((confidence) => ({ kind, confidence })),
  );
  it.each(table)("$kind / $confidence follows decideReply", async ({ kind, confidence }) => {
    const { deps } = await setup(() => triage({ kind, confidence }));
    deps.github.discussions = [discussion({ number: 4 })];
    const report = await runTriage(deps, options);
    if (kind === "usage_question" && confidence === "high") {
      expect(report.posted).toEqual([4]);
      return;
    }
    expect(report.drafted).toEqual([4]);
    expect(deps.github.comments).toEqual([]);
    expect(deps.github.labels).toEqual([
      { discussionId: "D_4", labels: [processedLabel, kindLabels[kind]] },
    ]);
    const [draft] = await deps.drafts.list();
    expect(draft).toMatchObject({ number: 4, kind, confidence, status: "pending" });
    expect(deps.notifier.sent).toEqual([
      { title: "audiflow community triage", message: "Draft reply ready for discussion #4" },
    ]);
  });

  it("stops calling Claude at the cap and leaves the rest for the next run", async () => {
    const { deps } = await setup(() => triage({ kind: "bug_report" }));
    deps.github.discussions = [1, 2, 3, 4].map((number) => discussion({ number }));
    const report = await runTriage(deps, { ...options, maxClaudeCalls: 2 });
    expect(report.claudeCalls).toBe(2);
    expect(report.drafted).toEqual([4, 3]);
    expect(report.deferred).toEqual([2, 1]);
    expect(deps.triager.inputs).toHaveLength(2);
  });

  it("makes no Claude call and loads no documents when nothing is new", async () => {
    const { deps } = await setup();
    deps.github.discussions = [discussion({ labels: [processedLabel] })];
    const report = await runTriage(deps, options);
    expect(report.claudeCalls).toBe(0);
    expect(deps.grounding.calls).toBe(0);
  });

  it("ends the run before any call when the documentation cannot be loaded", async () => {
    const { deps } = await setup();
    deps.github.discussions = [discussion()];
    deps.grounding.error = new Error("offline");
    await expect(runTriage(deps, options)).rejects.toThrow("offline");
    expect(deps.triager.inputs).toEqual([]);
    expect(await deps.failures.load()).toEqual({});
  });

  it("records a failure without labelling and goes on with the others", async () => {
    const { deps } = await setup((input) => {
      if (input.discussion.number === 2) throw new Error("Reply is too long (9000 characters)");
      return triage({ kind: "other", confidence: "low" });
    });
    deps.github.discussions = [discussion({ number: 1 }), discussion({ number: 2 })];
    const report = await runTriage(deps, options);
    expect(report.failed).toEqual([{ number: 2, error: "Reply is too long (9000 characters)" }]);
    expect(report.drafted).toEqual([1]);
    expect(deps.github.labels.map((l) => l.discussionId)).toEqual(["D_1"]);
    expect((await deps.failures.load())["2"]).toMatchObject({ attempts: 1 });
  });

  it("gives up after the retry cap and notifies the owner once", async () => {
    const { deps, advance } = await setup(() => {
      throw new Error("claude exited 1");
    });
    deps.github.discussions = [discussion({ number: 9 })];
    for (let attempt = 1; attempt <= maxAttemptsPerDiscussion; attempt += 1) {
      const report = await runTriage(deps, options);
      expect(report.failed).toHaveLength(1);
      advance(retryBackoffBaseMs * 2 ** attempt);
    }
    expect(deps.notifier.sent.map((n) => n.message)).toEqual([
      "Triage failed repeatedly for discussion #9; see failures list",
    ]);
    const later = await runTriage(deps, options);
    expect(later.claudeCalls).toBe(0);
    expect(later.skipped).toEqual([{ number: 9, reason: "retry_cap" }]);
    expect(deps.notifier.sent).toHaveLength(1);
  });

  it("clears the failure record once a retry succeeds", async () => {
    let fail = true;
    const { deps, advance } = await setup(() => {
      if (fail) throw new Error("timeout");
      return triage();
    });
    deps.github.discussions = [discussion()];
    await runTriage(deps, options);
    fail = false;
    advance(retryBackoffBaseMs);
    const report = await runTriage(deps, options);
    expect(report.posted).toEqual([1]);
    expect(await deps.failures.load()).toEqual({});
  });

  it("counts a failed label write as a failure but does not post twice", async () => {
    const { deps } = await setup();
    deps.github.discussions = [discussion()];
    deps.github.labelError = new Error("Labels missing in the repository: ai-triaged");
    const report = await runTriage(deps, options);
    expect(report.failed).toHaveLength(1);
    expect(deps.github.comments).toHaveLength(1);
    // GitHub now shows the owner's comment, which the next listing reports as the team's.
    deps.github.discussions = [
      discussion({ comments: [{ authorLogin: "owner", authorAssociation: "OWNER" }] }),
    ];
    deps.github.labelError = undefined;
    const next = await runTriage(deps, options);
    expect(next.claudeCalls).toBe(0);
    expect(deps.github.comments).toHaveLength(1);
  });

  it("keeps the draft when the notification fails", async () => {
    const { deps, logs } = await setup(() => triage({ kind: "feature_request" }));
    deps.github.discussions = [discussion()];
    deps.notifier.error = new Error("osascript exited 1");
    const report = await runTriage(deps, options);
    expect(report.drafted).toEqual([1]);
    expect(report.failed).toEqual([]);
    expect(logs.some((l) => l.event === "notify_failed")).toBe(true);
  });

  it("appends the duplicate link from the search result, not from the model", async () => {
    const { deps } = await setup(() => triage({ duplicateOf: 5 }));
    deps.github.discussions = [discussion({ number: 8 })];
    deps.github.searchHits = [
      {
        id: "D_5",
        number: 5,
        title: "Sleep timer?",
        url: "https://github.com/audiflow/community/discussions/5",
        bodyText: "same",
      },
    ];
    await runTriage(deps, options);
    expect(deps.github.comments[0]?.body).toContain(
      "This may already be discussed here: https://github.com/audiflow/community/discussions/5",
    );
    expect(deps.triager.inputs[0]?.candidates.map((c) => c.number)).toEqual([5]);
  });

  it("triages without duplicates when the search fails", async () => {
    const { deps } = await setup();
    deps.github.discussions = [discussion()];
    deps.github.searchError = new Error("rate limited");
    const report = await runTriage(deps, options);
    expect(report.posted).toEqual([1]);
    expect(deps.triager.inputs[0]?.candidates).toEqual([]);
  });

  it("writes nothing in a dry run", async () => {
    const { deps } = await setup(() => triage({ kind: "bug_report" }));
    deps.github.discussions = [discussion()];
    const report = await runTriage(deps, { ...options, dryRun: true });
    expect(report.dryRun.map((r) => r.decision)).toEqual(["draft"]);
    expect(deps.github.comments).toEqual([]);
    expect(deps.github.labels).toEqual([]);
    expect(await deps.drafts.list()).toEqual([]);
    expect(deps.notifier.sent).toEqual([]);
  });
});
