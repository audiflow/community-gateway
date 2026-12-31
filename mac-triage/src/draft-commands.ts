import {
  codePointLength,
  maxReviewedReplyLength,
  reviewedComment,
} from "../../src/ai/reply-text.ts";
import { type Draft, DraftError, type DraftStore } from "./drafts.ts";
import type { CommunityGitHub } from "./github.ts";
import { errorMessage } from "./json.ts";

/**
 * Posts a pending draft as the owner's reviewed comment. `replacement` is the owner's own
 * text (from stdin); it keeps its links, as `reviewedComment` only defuses mentions.
 */
export async function postDraft(
  store: DraftStore,
  github: CommunityGitHub,
  number: number,
  replacement: string | undefined,
  now: Date,
): Promise<Draft> {
  const draft = await store.pending(number);
  const reply = (replacement ?? draft.reply).trim();
  if (reply === "") throw new DraftError("The reply is empty; nothing was posted");
  if (maxReviewedReplyLength < codePointLength(reply)) {
    throw new DraftError(`The reply is longer than ${maxReviewedReplyLength} characters`);
  }
  const commentUrl = await github.addComment(
    draft.discussionId,
    reviewedComment(reply, draft.language),
  );
  try {
    return await store.markPosted(number, commentUrl, now);
  } catch (error) {
    // Do not let the owner post it again thinking the first attempt failed.
    throw new DraftError(
      `Posted ${commentUrl}, but the draft could not be marked posted: ${errorMessage(error)}`,
    );
  }
}

export function discardDraft(store: DraftStore, number: number, now: Date): Promise<Draft> {
  return store.markDiscarded(number, now);
}
