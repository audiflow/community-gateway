import { aiAnswerComment, withDuplicateLink } from "../../src/ai/reply-text.ts";
import { decideReply, type Triage } from "../../src/ai/triage.ts";
import type { Triager } from "./claude.ts";
import { aiAnsweredLabel, kindLabels, maxAttemptsPerDiscussion, processedLabel } from "./config.ts";
import type { DraftStore } from "./drafts.ts";
import { type DuplicateCandidate, findDuplicateCandidates } from "./duplicates.ts";
import type { FailureStore } from "./failures.ts";
import type { CommunityGitHub, Discussion } from "./github.ts";
import { type GroundingSource, selectDocuments } from "./grounding.ts";
import { errorMessage } from "./json.ts";
import { draftReadyMessage, gaveUpMessage, type Notifier, notificationTitle } from "./notify.ts";
import { type SkipReason, selectDiscussions } from "./selection.ts";

/** One JSON line per event in the launchd log. Never post or model text, only numbers. */
export type LogEvent = Readonly<Record<string, string | number | boolean | null>>;

export interface RunDependencies {
  github: CommunityGitHub;
  triager: Triager;
  grounding: GroundingSource;
  drafts: DraftStore;
  failures: FailureStore;
  notifier: Notifier;
  now: () => Date;
  log: (event: LogEvent) => void;
}

export interface RunOptions {
  maxClaudeCalls: number;
  /** Calls Claude but writes nothing: no comment, label, draft or notification. */
  dryRun: boolean;
}

export interface RunReport {
  claudeCalls: number;
  posted: number[];
  drafted: number[];
  failed: { number: number; error: string }[];
  /** Left for the next run because the call cap was reached. */
  deferred: number[];
  skipped: { number: number; reason: SkipReason }[];
  /** Dry runs only: what would have happened. */
  dryRun: { number: number; decision: string; triage: Triage }[];
}

/**
 * One pass over the community discussions. A failure on one discussion is recorded and
 * the loop goes on; it gets no processed label, so a later run retries it (see
 * `retryDecision`). Listing or loading the documentation failing ends the run before any
 * Claude call, and counts against no discussion.
 */
export async function runTriage(deps: RunDependencies, options: RunOptions): Promise<RunReport> {
  const report: RunReport = {
    claudeCalls: 0,
    posted: [],
    drafted: [],
    failed: [],
    deferred: [],
    skipped: [],
    dryRun: [],
  };
  const failures = await deps.failures.load();
  const discussions = await deps.github.listDiscussions();
  const selection = selectDiscussions(discussions, failures, deps.now().getTime());
  report.skipped.push(...selection.skipped);

  for (const { number, reason } of selection.skipped) {
    if (reason !== "retry_cap" || failures[String(number)]?.gaveUpNotified) continue;
    await notifyGaveUp(deps, number, options);
  }
  if (selection.candidates.length === 0) return report;

  const documents = await deps.grounding.documents();
  for (const discussion of selection.candidates) {
    if (options.maxClaudeCalls <= report.claudeCalls) {
      report.deferred.push(discussion.number);
      continue;
    }
    try {
      const candidates = await duplicateCandidates(deps, discussion);
      report.claudeCalls += 1;
      const triage = await deps.triager.triage({
        discussion,
        documents: selectDocuments(documents, `${discussion.title}\n${discussion.body}`),
        candidates,
      });
      const decision = decideReply(triage);
      deps.log({ event: "triaged", number: discussion.number, kind: triage.kind, decision });
      if (options.dryRun) {
        report.dryRun.push({ number: discussion.number, decision, triage });
        continue;
      }
      if (decision === "post_now") {
        await postAnswer(deps, discussion, triage, candidates);
        report.posted.push(discussion.number);
      } else {
        await writeDraft(deps, discussion, triage, candidates);
        report.drafted.push(discussion.number);
      }
      if (String(discussion.number) in failures) await deps.failures.clear(discussion.number);
    } catch (error) {
      const message = errorMessage(error);
      report.failed.push({ number: discussion.number, error: message });
      deps.log({ event: "failed", number: discussion.number, error: message });
      if (options.dryRun) continue;
      const record = await deps.failures.record(discussion.number, message, deps.now().getTime());
      if (maxAttemptsPerDiscussion <= record.attempts) {
        await notifyGaveUp(deps, discussion.number, options);
      }
    }
  }
  return report;
}

async function duplicateCandidates(
  deps: RunDependencies,
  discussion: Discussion,
): Promise<DuplicateCandidate[]> {
  try {
    return await findDuplicateCandidates(deps.github, discussion);
  } catch (error) {
    // The duplicate hint is optional; a search hiccup must not cost the triage.
    deps.log({ event: "search_failed", number: discussion.number, error: errorMessage(error) });
    return [];
  }
}

function replyBody(triage: Triage, candidates: readonly DuplicateCandidate[]): string {
  // The URL comes from GitHub's search result, not from the model.
  const duplicateUrl = candidates.find((c) => c.number === triage.duplicateOf)?.url;
  return withDuplicateLink(triage.reply, triage.language, duplicateUrl);
}

async function postAnswer(
  deps: RunDependencies,
  discussion: Discussion,
  triage: Triage,
  candidates: readonly DuplicateCandidate[],
): Promise<void> {
  const body = aiAnswerComment(replyBody(triage, candidates), triage.language);
  // Comment before labels: if labelling fails, the owner's comment makes the next run skip
  // the discussion (team_replied) instead of answering it twice.
  await deps.github.addComment(discussion.id, body);
  await deps.github.addLabels(discussion.id, [
    processedLabel,
    kindLabels[triage.kind],
    aiAnsweredLabel,
  ]);
}

async function writeDraft(
  deps: RunDependencies,
  discussion: Discussion,
  triage: Triage,
  candidates: readonly DuplicateCandidate[],
): Promise<void> {
  // Draft before labels: a labelled discussion without its draft would be lost.
  await deps.drafts.savePending({
    number: discussion.number,
    discussionId: discussion.id,
    url: discussion.url,
    title: discussion.title,
    kind: triage.kind,
    confidence: triage.confidence,
    language: triage.language,
    reply: replyBody(triage, candidates),
    duplicateOf: triage.duplicateOf,
    createdAt: deps.now().toISOString(),
    status: "pending",
    decidedAt: null,
    commentUrl: null,
  });
  await deps.github.addLabels(discussion.id, [processedLabel, kindLabels[triage.kind]]);
  try {
    await deps.notifier.notify(notificationTitle, draftReadyMessage(discussion.number));
  } catch (error) {
    // The draft exists and `drafts list` shows it; a missed banner is not worth a retry.
    deps.log({ event: "notify_failed", number: discussion.number, error: errorMessage(error) });
  }
}

async function notifyGaveUp(
  deps: RunDependencies,
  number: number,
  options: RunOptions,
): Promise<void> {
  if (options.dryRun) return;
  try {
    await deps.notifier.notify(notificationTitle, gaveUpMessage(number));
    await deps.failures.markGaveUpNotified(number);
  } catch (error) {
    deps.log({ event: "notify_failed", number, error: errorMessage(error) });
  }
}
