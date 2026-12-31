import type { Locale } from "../domain";
import type { PublishedPost } from "../follow-up/seams";
import type { DuplicateCandidate } from "./duplicates";
import type { GroundingDocument } from "./grounding";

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

export interface TriageInput {
  post: PublishedPost;
  documents: readonly GroundingDocument[];
  candidates: readonly DuplicateCandidate[];
}

/** Classifies a post and writes the reply; tests use a fake instead of Claude. */
export interface Triager {
  triage(input: TriageInput): Promise<Triage>;
}

/** The model's reply was missing, malformed or off-task; nothing is posted or stored. */
export class TriageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TriageError";
  }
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
