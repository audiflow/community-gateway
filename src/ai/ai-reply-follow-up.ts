import { ConfigurationError } from "../env";
import type { DraftNotifier, PostFollowUp, PublishedPost } from "../follow-up/seams";
import type { DiscussionCommenter } from "../posting/github-discussion-publisher";
import type { DraftRecord, DraftRepository } from "../storage/draft-repository";
import type { DuplicateCandidate, DuplicateFinder } from "./duplicates";
import { type GroundingDocument, type GroundingSource, selectDocuments } from "./grounding";
import { aiAnswerComment, withDuplicateLink } from "./reply-text";
import { decideReply, type Triager } from "./triage";

export interface AiReplyServices {
  grounding: GroundingSource;
  duplicates: DuplicateFinder;
  triager: Triager;
  commenter: DiscussionCommenter;
  drafts: DraftRepository;
  notifier: DraftNotifier;
  now(): number;
  newId(): string;
}

/**
 * Triages every post with Claude, then posts the answer at once or stores a draft for
 * the owner (see `decideReply`). Preset requests get a draft like any other kind; the
 * curator hand-off is a separate follow-up. Services are built lazily so a missing
 * ANTHROPIC_API_KEY only skips this follow-up.
 */
export function aiReplyFollowUp(services: () => AiReplyServices): PostFollowUp {
  return {
    name: "ai-reply",
    async afterPublish(post) {
      let built: AiReplyServices;
      try {
        built = services();
      } catch (error) {
        if (!(error instanceof ConfigurationError)) throw error;
        console.error(`AI reply skipped for post ${post.postId}`, error);
        return;
      }
      await replyTo(post, built);
    },
  };
}

async function replyTo(post: PublishedPost, services: AiReplyServices): Promise<void> {
  // Both are best effort: without documents the model should answer with low confidence,
  // and without candidates it simply finds no duplicate.
  const [documents, candidates] = await Promise.all([
    services.grounding.documents().catch((error: unknown): readonly GroundingDocument[] => {
      console.error(`grounding failed for post ${post.postId}`, error);
      return [];
    }),
    services.duplicates.candidates(post).catch((error: unknown): readonly DuplicateCandidate[] => {
      console.error(`duplicate search failed for post ${post.postId}`, error);
      return [];
    }),
  ]);
  const triage = await services.triager.triage({
    post,
    documents: selectDocuments(documents, `${post.title}\n${post.body}`),
    candidates,
  });
  const duplicate = candidates.find((candidate) => candidate.number === triage.duplicateOf);
  const body = withDuplicateLink(triage.reply, triage.language, duplicate?.url);
  const draft: DraftRecord = {
    id: services.newId(),
    postId: post.postId,
    discussionId: post.discussion.id,
    kind: triage.kind,
    confidence: triage.confidence,
    language: triage.language,
    body,
    duplicateOf: duplicate ? duplicate.number : null,
    status: "pending",
    createdAt: new Date(services.now()).toISOString(),
  };

  if (decideReply(triage) === "draft") {
    await services.drafts.save(draft);
    await services.notifier.draftCreated({ draftId: draft.id, post });
    return;
  }

  const comment = await services.commenter.addComment(
    post.discussion.id,
    aiAnswerComment(body, triage.language),
  );
  try {
    await services.drafts.save({
      ...draft,
      status: "auto_posted",
      decidedAt: draft.createdAt,
      postedCommentUrl: comment.url,
    });
  } catch (error) {
    // The answer is already public; only the audit row is missing.
    console.error(`recording AI answer ${comment.url} for post ${post.postId} failed`, error);
  }
}
