import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AiReplyServices, aiReplyFollowUp } from "../src/ai/ai-reply-follow-up";
import { aiAnswerLabels } from "../src/ai/reply-text";
import { type Triage, TriageError } from "../src/ai/triage";
import { ConfigurationError } from "../src/env";
import type { DraftNotifier, PublishedPost } from "../src/follow-up/seams";
import {
  FakeCommenter,
  FakeDuplicates,
  FakeGrounding,
  FakeTriager,
  InMemoryDraftRepository,
} from "./fakes";

const post: PublishedPost = {
  postId: "post-1",
  discussion: { id: "D_1", url: "https://github.com/audiflow/community/discussions/9" },
  category: "question",
  title: "スリープタイマーの使い方",
  body: "30分で止めたいです。",
  locale: "ja",
  hasEmail: true,
};

const answer: Triage = {
  kind: "usage_question",
  confidence: "high",
  language: "ja",
  reply: "プレーヤーの月のアイコンをタップします。",
  duplicateOf: null,
};

const duplicate = {
  number: 4,
  title: "Sleep timer",
  url: "https://github.com/audiflow/community/discussions/4",
  excerpt: "",
};

function setup(options: Partial<AiReplyServices> & { triage?: Triage | Error } = {}) {
  const commenter =
    options.commenter instanceof FakeCommenter ? options.commenter : new FakeCommenter();
  const drafts = new InMemoryDraftRepository();
  const notified: string[] = [];
  const notifier: DraftNotifier = {
    async draftCreated({ draftId }) {
      notified.push(draftId);
    },
  };
  const triager = new FakeTriager(options.triage ?? answer);
  const services: AiReplyServices = {
    grounding: options.grounding ?? new FakeGrounding(),
    duplicates: options.duplicates ?? new FakeDuplicates(),
    triager,
    commenter,
    drafts,
    notifier,
    now: () => Date.UTC(2026, 11, 31, 12),
    newId: () => "draft-1",
  };
  return { followUp: aiReplyFollowUp(() => services), commenter, drafts, notified, triager };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("aiReplyFollowUp", () => {
  it("posts a high-confidence usage answer at once with the Japanese AI label", async () => {
    const { followUp, commenter, drafts, notified } = setup();
    await followUp.afterPublish(post);

    expect(commenter.comments).toEqual([
      {
        discussionId: "D_1",
        body: `${aiAnswerLabels.ja}\n\nプレーヤーの月のアイコンをタップします。\n`,
      },
    ]);
    expect(drafts.drafts).toEqual([
      expect.objectContaining({
        id: "draft-1",
        postId: "post-1",
        status: "auto_posted",
        postedCommentUrl: "https://github.com/audiflow/community/discussions/1#discussioncomment-1",
        decidedAt: "2026-12-31T12:00:00.000Z",
      }),
    ]);
    expect(notified).toEqual([]);
  });

  it("labels an English answer in English", async () => {
    const { followUp, commenter } = setup({
      triage: { ...answer, language: "en", reply: "Tap the moon." },
    });
    await followUp.afterPublish({ ...post, locale: "en" });
    expect(commenter.comments[0]?.body.startsWith(aiAnswerLabels.en)).toBe(true);
  });

  it.each([
    ["a usage question below high confidence", { kind: "usage_question", confidence: "medium" }],
    ["a bug report", { kind: "bug_report", confidence: "high" }],
    ["a feature request", { kind: "feature_request", confidence: "low" }],
    ["a preset request", { kind: "preset_request", confidence: "high" }],
    ["anything else", { kind: "other", confidence: "high" }],
  ] as const)("stores %s as a pending draft and posts nothing", async (_name, verdict) => {
    const { followUp, commenter, drafts, notified } = setup({ triage: { ...answer, ...verdict } });
    await followUp.afterPublish(post);

    expect(commenter.comments).toEqual([]);
    expect(drafts.drafts).toEqual([
      {
        id: "draft-1",
        postId: "post-1",
        discussionId: "D_1",
        kind: verdict.kind,
        confidence: verdict.confidence,
        language: "ja",
        body: answer.reply,
        duplicateOf: null,
        status: "pending",
        createdAt: "2026-12-31T12:00:00.000Z",
      },
    ]);
    expect(notified).toEqual(["draft-1"]);
  });

  it("links the duplicate the model named, using GitHub's URL", async () => {
    const { followUp, commenter, drafts, triager } = setup({
      duplicates: new FakeDuplicates([duplicate]),
      triage: { ...answer, duplicateOf: 4 },
    });
    await followUp.afterPublish(post);

    expect(triager.inputs[0]?.candidates).toEqual([duplicate]);
    expect(commenter.comments[0]?.body).toContain(
      "同じ内容の投稿があるかもしれません: https://github.com/audiflow/community/discussions/4",
    );
    expect(drafts.drafts[0]?.duplicateOf).toBe(4);
  });

  it("still triages when grounding and the duplicate search fail", async () => {
    const { followUp, triager, commenter } = setup({
      grounding: new FakeGrounding(new Error("raw.githubusercontent.com down")),
      duplicates: new FakeDuplicates(new Error("search down")),
    });
    await followUp.afterPublish(post);
    expect(triager.inputs[0]).toMatchObject({ documents: [], candidates: [] });
    expect(commenter.comments).toHaveLength(1);
  });

  it("posts and stores nothing when the model output is unusable", async () => {
    const { followUp, commenter, drafts } = setup({ triage: new TriageError("Reply is not JSON") });
    await expect(followUp.afterPublish(post)).rejects.toThrow(TriageError);
    expect(commenter.comments).toEqual([]);
    expect(drafts.drafts).toEqual([]);
  });

  it("keeps a posted answer when recording it fails", async () => {
    const { followUp, commenter, drafts } = setup();
    drafts.save = async () => {
      throw new Error("D1 down");
    };
    await expect(followUp.afterPublish(post)).resolves.toBeUndefined();
    expect(commenter.comments).toHaveLength(1);
  });

  it("logs a missing API key and does nothing", async () => {
    const followUp = aiReplyFollowUp(() => {
      throw new ConfigurationError("ANTHROPIC_API_KEY is not set");
    });
    await expect(followUp.afterPublish(post)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      "AI reply skipped for post post-1",
      expect.any(ConfigurationError),
    );
  });
});
