/**
 * Not imported by the Worker: AI triage runs on the owner's Mac (`mac-triage/`), which
 * reuses these kinds and the post-now rule so they stay in one reviewed place instead of
 * being redefined in the script. Imports carry `.ts` extensions for Node's type stripping.
 */
import type { Locale } from "../domain.ts";

export const triageKinds = [
  "usage_question",
  "bug_report",
  "feature_request",
  "preset_request",
  "other",
] as const;
export type TriageKind = (typeof triageKinds)[number];

export const confidences = ["high", "medium", "low"] as const;
export type Confidence = (typeof confidences)[number];

/** The model's verdict after validation; `reply` is Markdown already made safe to post. */
export interface Triage {
  kind: TriageKind;
  confidence: Confidence;
  /** The poster's language, which the reply and its label are written in. */
  language: Locale;
  reply: string;
  /** Number of an existing discussion that asks the same thing, if any. */
  duplicateOf: number | null;
}

export type ReplyDecision = "post_now" | "draft";

/**
 * Provisional (audiflow/community-gateway#1): only usage questions the model answers with
 * high confidence are posted without review. A wrong answer under an AI label still costs
 * the poster's trust, and medium confidence was not judged safe enough to skip the owner;
 * bug reports, requests and anything else always need a human decision.
 */
export const postNowConfidences: readonly Confidence[] = ["high"];
export const postNowKinds: readonly TriageKind[] = ["usage_question"];

export function decideReply(triage: Pick<Triage, "kind" | "confidence">): ReplyDecision {
  const postNow =
    postNowKinds.includes(triage.kind) && postNowConfidences.includes(triage.confidence);
  return postNow ? "post_now" : "draft";
}
