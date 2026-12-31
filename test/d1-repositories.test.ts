import { describe, expect, it } from "vitest";
import { D1PostRepository, type PostRecord } from "../src/storage/post-repository";
import { D1RateLimitStore } from "../src/storage/rate-limit-store";
import { sqliteD1 } from "./sqlite-d1";

const post: PostRecord = {
  id: "post-1",
  discussionId: "D_1",
  discussionUrl: "https://github.com/audiflow/community/discussions/1",
  category: "bug",
  title: "Playback stops",
  name: "Taro",
  email: "taro@example.com",
  locale: "ja",
  appVersion: "2.4.1",
  platform: "ios",
  createdAt: "2026-12-31T12:00:00.000Z",
};

describe("D1PostRepository", () => {
  it("stores every field, with NULL for what the poster left out", async () => {
    const { db, sqlite } = sqliteD1();
    const repository = new D1PostRepository(db);
    await repository.save(post);
    await repository.save({
      id: "post-2",
      discussionId: "D_2",
      discussionUrl: "https://github.com/audiflow/community/discussions/2",
      category: "question",
      title: "How?",
      locale: "en",
      createdAt: "2026-12-31T12:01:00.000Z",
    });
    expect(sqlite.prepare("SELECT * FROM posts ORDER BY id").all()).toEqual([
      {
        id: "post-1",
        discussion_node_id: "D_1",
        discussion_url: "https://github.com/audiflow/community/discussions/1",
        category: "bug",
        title: "Playback stops",
        name: "Taro",
        email: "taro@example.com",
        locale: "ja",
        app_version: "2.4.1",
        platform: "ios",
        created_at: "2026-12-31T12:00:00.000Z",
      },
      {
        id: "post-2",
        discussion_node_id: "D_2",
        discussion_url: "https://github.com/audiflow/community/discussions/2",
        category: "question",
        title: "How?",
        name: null,
        email: null,
        locale: "en",
        app_version: null,
        platform: null,
        created_at: "2026-12-31T12:01:00.000Z",
      },
    ]);
  });

  it("refuses a second row for the same discussion", async () => {
    const { db } = sqliteD1();
    const repository = new D1PostRepository(db);
    await repository.save(post);
    await expect(repository.save({ ...post, id: "post-2" })).rejects.toThrow(/UNIQUE/);
  });
});

describe("D1RateLimitStore", () => {
  it("returns one address's attempts at or after the cutoff", async () => {
    const { db } = sqliteD1();
    const store = new D1RateLimitStore(db);
    await store.recordAttempt("a", 100, 0);
    await store.recordAttempt("a", 200, 0);
    await store.recordAttempt("b", 200, 0);
    expect(await store.attemptsSince("a", 200)).toEqual([200]);
    expect(await store.attemptsSince("a", 0)).toEqual([100, 200]);
    expect(await store.attemptsSince("c", 0)).toEqual([]);
  });

  it("prunes rows older than the window for every address on write", async () => {
    const { db, sqlite } = sqliteD1();
    const store = new D1RateLimitStore(db);
    await store.recordAttempt("a", 100, 0);
    await store.recordAttempt("b", 150, 0);
    await store.recordAttempt("c", 300, 200);
    expect(sqlite.prepare("SELECT ip_hash, attempted_at FROM rate_limit_attempts").all()).toEqual([
      { ip_hash: "c", attempted_at: 300 },
    ]);
  });
});
