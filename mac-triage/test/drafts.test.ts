import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { maxReviewedReplyLength } from "../../src/ai/reply-text.ts";
import { discardDraft, postDraft } from "../src/draft-commands.ts";
import { type Draft, DraftStore } from "../src/drafts.ts";
import { FakeGitHub } from "./fakes.ts";
import { useTempDir } from "./temp.ts";

const tempDir = useTempDir();
const at = new Date("2026-12-31T01:00:00Z");

function draft(number: number, overrides: Partial<Draft> = {}): Draft {
  return {
    number,
    discussionId: `D_${number}`,
    url: `https://github.com/audiflow/community/discussions/${number}`,
    title: "Crash on start",
    kind: "bug_report",
    confidence: "medium",
    language: "en",
    reply: "Thanks! Which app version?",
    duplicateOf: null,
    createdAt: "2026-12-31T00:00:00Z",
    status: "pending",
    decidedAt: null,
    commentUrl: null,
    ...overrides,
  };
}

async function store(): Promise<{ store: DraftStore; dir: string }> {
  const dir = join(await tempDir(), "drafts");
  return { store: new DraftStore(dir), dir };
}

describe("DraftStore", () => {
  it("writes and lists drafts in number order", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(12));
    await drafts.savePending(draft(3));
    expect((await drafts.list()).map((d) => d.number)).toEqual([3, 12]);
    expect(await drafts.get(12)).toEqual(draft(12));
  });

  it("returns no drafts before the directory exists", async () => {
    const { store: drafts } = await store();
    expect(await drafts.list()).toEqual([]);
  });

  it("never replaces a draft the owner already decided on", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(4));
    await drafts.markDiscarded(4, at);
    await expect(drafts.savePending(draft(4))).rejects.toThrow("already discarded");
  });

  it("rejects a hand-edited file with a bad field", async () => {
    const { store: drafts, dir } = await store();
    await drafts.savePending(draft(5));
    await writeFile(join(dir, "5.json"), JSON.stringify({ ...draft(5), kind: "spam" }));
    await expect(drafts.get(5)).rejects.toThrow("bad kind");
  });
});

describe("postDraft", () => {
  it("posts the draft with the reviewed footer and marks it posted", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(7));
    const github = new FakeGitHub();
    const posted = await postDraft(drafts, github, 7, undefined, at);
    expect(github.comments).toEqual([
      {
        discussionId: "D_7",
        body: "Thanks! Which app version?\n\n---\n\n_Reviewed by the audiflow team._\n",
      },
    ]);
    expect(posted).toMatchObject({ status: "posted", decidedAt: at.toISOString() });
    expect(posted.commentUrl).toContain("discussioncomment");
    await expect(postDraft(drafts, github, 7, undefined, at)).rejects.toThrow("already posted");
    expect(github.comments).toHaveLength(1);
  });

  it("posts the owner's replacement text in the draft's language", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(8, { language: "ja" }));
    const github = new FakeGitHub();
    await postDraft(drafts, github, 8, "  ご報告ありがとうございます。  \n", at);
    expect(github.comments[0]?.body).toBe(
      "ご報告ありがとうございます。\n\n---\n\n_audiflow のチームが確認しました。_\n",
    );
  });

  it("refuses an empty or oversized replacement and posts nothing", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(9));
    const github = new FakeGitHub();
    await expect(postDraft(drafts, github, 9, "   ", at)).rejects.toThrow("empty");
    await expect(
      postDraft(drafts, github, 9, "a".repeat(maxReviewedReplyLength + 1), at),
    ).rejects.toThrow("longer");
    expect(github.comments).toEqual([]);
    expect((await drafts.get(9))?.status).toBe("pending");
  });

  it("leaves the draft pending when GitHub fails", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(10));
    const github = new FakeGitHub();
    github.commentError = new Error("gh exited 1");
    await expect(postDraft(drafts, github, 10, undefined, at)).rejects.toThrow("gh exited 1");
    expect((await drafts.get(10))?.status).toBe("pending");
  });

  it("fails for a number without a draft", async () => {
    const { store: drafts } = await store();
    await expect(postDraft(drafts, new FakeGitHub(), 99, undefined, at)).rejects.toThrow(
      "No draft for discussion #99",
    );
  });
});

describe("discardDraft", () => {
  it("marks the draft discarded without touching GitHub", async () => {
    const { store: drafts } = await store();
    await drafts.savePending(draft(11));
    expect(await discardDraft(drafts, 11, at)).toMatchObject({ status: "discarded" });
    await expect(discardDraft(drafts, 11, at)).rejects.toThrow("already discarded");
  });
});
