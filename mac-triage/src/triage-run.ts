import { aiAnswerComment, withDuplicateLink } from "../../src/ai/reply-text.ts";
import { decideReply, type Triage } from "../../src/ai/triage.ts";
import type { Triager } from "./claude.ts";
import {
  aiAnsweredLabel,
  claudeCallsPerPost,
  kindLabels,
  maxAttemptsPerDiscussion,
  processedLabel,
} from "./config.ts";
import type { DraftStore } from "./drafts.ts";
import { type DuplicateCandidate, findDuplicateCandidates } from "./duplicates.ts";
import type { FailureStore } from "./failures.ts";
import type { CommunityGitHub, Discussion } from "./github.ts";
import {
  type ContentsEntry,
  documentId,
  fallbackSelection,
  fitDocuments,
  type GroundingDocument,
  type GroundingSource,
  maxSelectedDocuments,
  tableOfContents,
} from "./grounding.ts";
import { asRecord, asString, errorMessage, parseJson } from "./json.ts";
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

/** What the `triage` command needs: reading GitHub and calling Claude, nothing that writes. */
export type TriageOneDependencies = Pick<
  RunDependencies,
  "github" | "triager" | "grounding" | "log"
>;

export interface RunOptions {
  /** `claude -p` invocations, not posts; each post uses `claudeCallsPerPost`. */
  maxClaudeCalls: number;
  /** Calls Claude but writes nothing: no comment, label, draft or notification. */
  dryRun: boolean;
}

/** The outcome of triaging one discussion, before anything is written. */
export interface TriageOutcome {
  number: number;
  /** Ids of the documents whose text the answer call got, in the order they were sent. */
  documents: string[];
  /** The selection call failed or named nothing, so the default documents were used. */
  selectionFallback: boolean;
  decision: ReturnType<typeof decideReply>;
  triage: Triage;
  candidates: DuplicateCandidate[];
}

export interface RunReport {
  /** `claude -p` invocations made. */
  claudeCalls: number;
  posted: number[];
  drafted: number[];
  failed: { number: number; error: string }[];
  /** Left for the next run because the call cap was reached. */
  deferred: number[];
  skipped: { number: number; reason: SkipReason }[];
  /** Dry runs only: what would have happened. */
  dryRun: Omit<TriageOutcome, "candidates">[];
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
  const contents = tableOfContents(documents);
  for (const discussion of selection.candidates) {
    // A post is started only when both of its calls fit, so none is left half-triaged.
    if (options.maxClaudeCalls < report.claudeCalls + claudeCallsPerPost) {
      report.deferred.push(discussion.number);
      continue;
    }
    try {
      // Counted before the calls: a call that fails still used the quota.
      report.claudeCalls += claudeCallsPerPost;
      const outcome = await triageDiscussion(deps, discussion, documents, contents);
      const { triage, decision, candidates } = outcome;
      if (options.dryRun) {
        const { candidates: _omitted, ...entry } = outcome;
        report.dryRun.push(entry);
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

/**
 * Triages one post the way a run would, with the same two calls, but writes nothing and
 * ignores labels and skip rules: for checking a prompt or document change against a real
 * or made-up post (`cli.ts triage <n> --dry-run` or `triage --stdin --dry-run`).
 */
export async function triageOne(
  deps: TriageOneDependencies,
  discussion: Discussion,
): Promise<TriageOutcome> {
  const documents = await deps.grounding.documents();
  return triageDiscussion(deps, discussion, documents, tableOfContents(documents));
}

/** Number 0 marks a post that is not on GitHub; no discussion has that number. */
export const inputPostNumber = 0;

/**
 * A post given as JSON `{"title": "...", "body": "..."}` (the `triage --stdin` form), as a
 * discussion that exists nowhere: it is never written anywhere, so it needs no id or URL.
 * Anything but two strings with a non-empty title is rejected.
 */
export function postFromInput(text: string): Discussion {
  const record = asRecord(parseJson(text));
  const title = asString(record?.title);
  const body = asString(record?.body);
  if (title === undefined || title.trim() === "" || body === undefined) {
    throw new Error('Input must be JSON {"title": string, "body": string} with a title');
  }
  return {
    id: "",
    number: inputPostNumber,
    title,
    body,
    url: "",
    categorySlug: "q-a",
    createdAt: "",
    closed: false,
    locked: false,
    isAnswered: false,
    authorLogin: null,
    authorAssociation: "NONE",
    labels: [],
    comments: [],
  };
}

/**
 * The two Claude calls for one post: the first picks documents from the table of
 * contents, the second answers from their full text. A failed or empty selection is not
 * worth losing the post over, so it falls back to the default documents and is logged.
 */
async function triageDiscussion(
  deps: TriageOneDependencies,
  discussion: Discussion,
  documents: readonly GroundingDocument[],
  contents: readonly ContentsEntry[],
): Promise<TriageOutcome> {
  const candidates = await duplicateCandidates(deps, discussion);
  let ids: string[] = [];
  try {
    ids = await deps.triager.selectDocuments({
      discussion,
      contents,
      maxDocuments: maxSelectedDocuments,
    });
  } catch (error) {
    deps.log({ event: "selection_failed", number: discussion.number, error: errorMessage(error) });
  }
  const selectionFallback = ids.length === 0;
  const selected = fitDocuments(documents, selectionFallback ? fallbackSelection(documents) : ids);
  const documentIds = selected.map((document) => documentId(document));
  deps.log({
    event: "documents_selected",
    number: discussion.number,
    documents: documentIds.join(","),
    fallback: selectionFallback,
  });
  const triage = await deps.triager.triage({
    discussion,
    contents,
    documents: selected,
    candidates,
  });
  const decision = decideReply(triage);
  deps.log({ event: "triaged", number: discussion.number, kind: triage.kind, decision });
  return {
    number: discussion.number,
    documents: documentIds,
    selectionFallback,
    decision,
    triage,
    candidates,
  };
}

async function duplicateCandidates(
  deps: TriageOneDependencies,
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
