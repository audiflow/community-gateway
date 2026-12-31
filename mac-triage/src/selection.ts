import { maintainerAssociations, processedLabel } from "./config.ts";
import type { FailureRecord } from "./failures.ts";
import { retryDecision } from "./failures.ts";
import type { Discussion } from "./github.ts";

export type SkipReason =
  | "processed"
  | "closed"
  | "locked"
  | "answered"
  | "by_team"
  | "team_replied"
  | "retry_cap"
  | "backoff";

export interface Selection {
  /** Newest first, so a new poster is answered before the backlog. */
  candidates: readonly Discussion[];
  skipped: readonly { number: number; reason: SkipReason }[];
}

/**
 * Which discussions still need triage. Form posts and posts made directly on GitHub are
 * treated the same. Skipped without a label, because the processed label would claim the
 * AI looked at them; skipping costs no Claude call, only a place in the listing.
 */
export function selectDiscussions(
  discussions: readonly Discussion[],
  failures: Readonly<Record<string, FailureRecord>>,
  now: number,
): Selection {
  const candidates: Discussion[] = [];
  const skipped: { number: number; reason: SkipReason }[] = [];
  for (const discussion of discussions) {
    const reason = skipReason(discussion, failures[String(discussion.number)], now);
    if (reason) skipped.push({ number: discussion.number, reason });
    else candidates.push(discussion);
  }
  candidates.sort((a, b) => b.number - a.number);
  return { candidates, skipped };
}

function skipReason(
  discussion: Discussion,
  failure: FailureRecord | undefined,
  now: number,
): SkipReason | undefined {
  if (discussion.labels.includes(processedLabel)) return "processed";
  if (discussion.closed) return "closed";
  if (discussion.locked) return "locked";
  if (discussion.isAnswered) return "answered";
  // Announcements and notes by the team are not questions for the AI.
  if (maintainerAssociations.includes(discussion.authorAssociation)) return "by_team";
  // The team already replied, so an AI reply would only get in the way. This also stops a
  // second AI answer when posting worked but labelling failed: the script posts as the owner.
  if (discussion.comments.some((c) => maintainerAssociations.includes(c.authorAssociation))) {
    return "team_replied";
  }
  if (failure) {
    const retry = retryDecision(failure, now);
    if (retry === "give_up") return "retry_cap";
    if (retry === "wait") return "backoff";
  }
  return undefined;
}
