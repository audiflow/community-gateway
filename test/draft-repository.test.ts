import { describe, expect, it } from "vitest";
import { D1DraftRepository, type DraftRecord } from "../src/storage/draft-repository";
import { D1PostRepository } from "../src/storage/post-repository";
import { sqliteD1 } from "./sqlite-d1";

const draft: DraftRecord = {
  id: "draft-1",
  postId: "post-1",
  discussionId: "D_1",
  kind: "bug_report",
  confidence: "medium",
  language: "ja",
  body: "ご報告ありがとうございます。",
  duplicateOf: 4,
  status: "pending",
  createdAt: "2026-12-31T12:00:00.000Z",
};

async function setup() {
  const { db, sqlite } = sqliteD1();
  await new D1PostRepository(db).save({
    id: "post-1",
    discussionId: "D_1",
    discussionUrl: "https://github.com/audiflow/community/discussions/9",
    category: "bug",
    title: "再生が止まる",
    email: "taro@example.com",
    locale: "ja",
    createdAt: "2026-12-31T11:59:00.000Z",
  });
  return { repository: new D1DraftRepository(db), sqlite };
}

describe("D1DraftRepository", () => {
  it("stores a draft and lists it with its post, oldest first", async () => {
    const { repository } = await setup();
    await repository.save({ ...draft, id: "draft-2", createdAt: "2026-12-31T13:00:00.000Z" });
    await repository.save(draft);
    await repository.save({
      ...draft,
      id: "draft-3",
      status: "auto_posted",
      postedCommentUrl: "u",
    });

    const pending = await repository.listPending(10);
    expect(pending.map((d) => d.id)).toEqual(["draft-1", "draft-2"]);
    expect(pending[0]).toEqual({
      ...draft,
      postTitle: "再生が止まる",
      discussionUrl: "https://github.com/audiflow/community/discussions/9",
    });
    expect(await repository.listPending(1)).toHaveLength(1);
    expect(await repository.findPending("draft-3")).toBeUndefined();
  });

  it("needs the post to exist", async () => {
    const { repository } = await setup();
    await expect(repository.save({ ...draft, postId: "missing" })).rejects.toThrow(/FOREIGN KEY/);
  });

  it("rejects values outside the schema's sets", async () => {
    const { repository } = await setup();
    const bad = { ...draft, status: "posted" } as unknown as DraftRecord;
    await expect(repository.save(bad)).rejects.toThrow(/CHECK/);
  });

  it("claims, records and releases approvals once", async () => {
    const { repository, sqlite } = await setup();
    await repository.save(draft);

    expect(await repository.claimForApproval("draft-1", "2026-12-31T14:00:00.000Z")).toBe(true);
    expect(await repository.claimForApproval("draft-1", "2026-12-31T14:00:01.000Z")).toBe(false);
    expect(await repository.discard("draft-1", "2026-12-31T14:00:02.000Z")).toBe(false);

    await repository.releaseClaim("draft-1");
    expect(await repository.findPending("draft-1")).toMatchObject({ status: "pending" });

    await repository.claimForApproval("draft-1", "2026-12-31T15:00:00.000Z");
    await repository.recordPosted("draft-1", "Edited", "https://github.com/c/1");
    await repository.releaseClaim("draft-1");
    expect(
      sqlite.prepare("SELECT status, body, decided_at, posted_comment_url FROM drafts").get(),
    ).toEqual({
      status: "approved",
      body: "Edited",
      decided_at: "2026-12-31T15:00:00.000Z",
      posted_comment_url: "https://github.com/c/1",
    });
  });

  it("discards only pending drafts", async () => {
    const { repository } = await setup();
    await repository.save(draft);
    expect(await repository.discard("draft-1", "2026-12-31T14:00:00.000Z")).toBe(true);
    expect(await repository.discard("draft-1", "2026-12-31T14:00:00.000Z")).toBe(false);
    expect(await repository.listPending(10)).toEqual([]);
  });
});
