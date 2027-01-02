import { homedir } from "node:os";
import { join } from "node:path";
import type { TriageKind } from "../../src/ai/triage.ts";

export interface RepositoryRef {
  owner: string;
  name: string;
}

export const communityRepository: RepositoryRef = { owner: "audiflow", name: "community" };

/**
 * Marks a discussion as handled so the next run does not pick it again. Added after an
 * answer is posted or a draft is written; never after a failure, so a failure is retried.
 */
export const processedLabel = "ai-triaged";
/** Added next to the processed label when Claude's answer was posted without review. */
export const aiAnsweredLabel = "ai-answered";
/** One label per kind so the owner can filter the forum by what the model saw. */
export const kindLabels: Readonly<Record<TriageKind, string>> = {
  usage_question: "kind:usage-question",
  bug_report: "kind:bug-report",
  feature_request: "kind:feature-request",
  preset_request: "kind:preset-request",
  other: "kind:other",
};

/** Every label the script writes; each must exist in the community repository. */
export const requiredLabels: readonly string[] = [
  processedLabel,
  aiAnsweredLabel,
  ...Object.values(kindLabels),
];

/**
 * Every post costs two `claude -p` invocations: a small one that picks the documents from
 * the table of contents, then the answer. The per-run cap counts invocations, not posts,
 * so the number in the config is exactly what reaches the subscription.
 */
export const claudeCallsPerPost = 2;

/**
 * Claude runs on the owner's subscription, whose quota is shared with their own work. A
 * run every five minutes with at most ten invocations (five posts) bounds a burst of posts
 * (or a spam wave) to 120 invocations, 60 of them answer calls, an hour; whatever is left
 * waits for the next run. A post is started only when both of its calls fit the cap.
 */
export const defaultMaxClaudeCallsPerRun = 10;

/**
 * A discussion that keeps failing (say, the model always returns an oversized reply) would
 * otherwise use one call of every run forever. Three attempts with growing gaps cover
 * transient failures; after that the owner is notified and must clear it by hand.
 */
export const maxAttemptsPerDiscussion = 3;
/** Gap before the next attempt: 10 minutes after the first failure, then 20. */
export const retryBackoffBaseMs = 10 * 60 * 1000;

/** A run takes a few minutes at most; an older lock is left over from a crash. */
export const staleLockMs = 30 * 60 * 1000;
/** One `claude -p` call; a hung call must not hold the lock until it goes stale. */
export const claudeTimeoutMs = 3 * 60 * 1000;
/** One `gh` call. */
export const ghTimeoutMs = 60 * 1000;

/** Newest discussions looked at per run: 4 pages of 50 covers the forum's backlog. */
export const listPageSize = 50;
export const maxListPages = 4;

/**
 * Authors whose posts and comments count as the team's. The form's GitHub App posts with
 * association NONE, so form posts are still triaged.
 */
export const maintainerAssociations: readonly string[] = ["OWNER", "MEMBER", "COLLABORATOR"];

/** Outside the repository: drafts hold public text, but they are the owner's work queue. */
export const defaultDataDir = join(
  homedir(),
  "Library",
  "Application Support",
  "audiflow-community-triage",
);

export interface DataPaths {
  drafts: string;
  failures: string;
  groundingCache: string;
  lock: string;
}

export function dataPaths(dataDir: string): DataPaths {
  return {
    drafts: join(dataDir, "drafts"),
    failures: join(dataDir, "failures.json"),
    groundingCache: join(dataDir, "grounding-cache.json"),
    lock: join(dataDir, "run.lock"),
  };
}
