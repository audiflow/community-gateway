import type { Category, CreatedDiscussion, Locale } from "../domain";

/**
 * A post that is already public. The email is deliberately absent: a follow-up that
 * needs it (reply notification mail) reads it from D1 by `postId`, so no other
 * integration can leak it by accident.
 */
export interface PublishedPost {
  postId: string;
  discussion: CreatedDiscussion;
  category: Category;
  title: string;
  body: string;
  locale: Locale;
  hasEmail: boolean;
}

/**
 * Work that runs after a post is public, off the response path (`ctx.waitUntil`). Later
 * PRs plug in here without touching the handler: AI triage and replies, email
 * subscription confirmation, and the preset request hand-off.
 */
export interface PostFollowUp {
  /** Shown in logs when the follow-up fails. */
  readonly name: string;
  afterPublish(post: PublishedPost): Promise<void>;
}

/**
 * Tells the owner that an AI draft waits on /admin. The email PR (Resend) implements it;
 * until then nothing is sent and the owner checks /admin.
 */
export interface DraftNotifier {
  draftCreated(draft: { draftId: string; post: PublishedPost }): Promise<void>;
}

export const silentDraftNotifier: DraftNotifier = {
  async draftCreated() {},
};

/** Hands a preset request to audiflow-preset-curator, which opens the preset PR. */
export interface PresetRequestHandoff {
  handOff(post: PublishedPost): Promise<void>;
}

export function presetRequestFollowUp(handoff: PresetRequestHandoff): PostFollowUp {
  return {
    name: "preset-request-handoff",
    async afterPublish(post) {
      if (post.category !== "preset") return;
      await handoff.handOff(post);
    },
  };
}

/** Runs every follow-up; one failing never stops the others or reaches the poster. */
export async function runFollowUps(
  followUps: readonly PostFollowUp[],
  post: PublishedPost,
): Promise<void> {
  const results = await Promise.allSettled(followUps.map((f) => f.afterPublish(post)));
  results.forEach((result, index) => {
    if (result.status === "fulfilled") return;
    console.error(
      `follow-up ${followUps[index]?.name} failed for post ${post.postId}`,
      result.reason,
    );
  });
}
