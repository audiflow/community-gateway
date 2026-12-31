import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiReplyFollowUp } from "../src/ai/ai-reply-follow-up";
import { TriageError } from "../src/ai/triage";
import { ConfigurationError } from "../src/env";
import { handleRequest } from "../src/handler";
import {
  FakeCommenter,
  FakeDuplicates,
  FakeGrounding,
  FakePublisher,
  FakeTriager,
  FakeVerifier,
  InMemoryDraftRepository,
  testGateway,
} from "./fakes";

const origin = "https://community-gateway.example.workers.dev";

function postForm(fields: Record<string, string>, headers: Record<string, string> = {}): Request {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return new Request(`${origin}/`, {
    method: "POST",
    body: form,
    headers: { "CF-Connecting-IP": "203.0.113.7", ...headers },
  });
}

const submission = {
  lang: "en",
  category: "bug",
  title: "Playback stops",
  body: "Playback stops after ten minutes on CarPlay.",
  name: "Taro",
  email: "taro@example.com",
  appVersion: "2.4.1",
  platform: "ios",
  "cf-turnstile-response": "token-ok",
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /", () => {
  it("renders the form with the app's prefill", async () => {
    const { deps } = testGateway();
    const response = await handleRequest(
      new Request(`${origin}/?lang=ja&category=preset&version=2.4.1&platform=ios`),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    const page = await response.text();
    expect(page).toContain('<html lang="ja">');
    expect(page).toContain('<option value="preset" selected>');
  });

  it("renders without any secrets configured", async () => {
    const { deps } = testGateway();
    deps.services = () => {
      throw new ConfigurationError("not set up");
    };
    const response = await handleRequest(new Request(`${origin}/`), deps);
    expect(response.status).toBe(200);
  });

  it("returns 404 elsewhere and 405 for other methods", async () => {
    const { deps } = testGateway();
    expect((await handleRequest(new Request(`${origin}/admin`), deps)).status).toBe(404);
    const put = await handleRequest(new Request(`${origin}/`, { method: "PUT" }), deps);
    expect(put.status).toBe(405);
  });
});

describe("POST /", () => {
  it("creates the discussion, stores the post with its email, and thanks the poster", async () => {
    const gateway = testGateway();
    const response = await handleRequest(postForm(submission), gateway.deps);

    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('href="https://github.com/audiflow/community/discussions/1"');
    expect(page).toContain("We will email you");

    expect(gateway.verifier.calls).toEqual([{ token: "token-ok", remoteIp: "203.0.113.7" }]);
    expect(gateway.publisher.created).toHaveLength(1);
    const created = gateway.publisher.created[0];
    expect(created?.category).toBe("bug");
    expect(created?.title).toBe("Playback stops");
    expect(created?.body).toContain("Playback stops after ten minutes on CarPlay.");
    expect(created?.body).toContain("(by Taro, app 2.4.1, iOS)");
    // The email must never reach GitHub.
    expect(JSON.stringify(gateway.publisher.created)).not.toContain("taro@example.com");

    expect(gateway.posts.posts).toEqual([
      {
        id: "post-1",
        discussionId: "D_kw1",
        discussionUrl: "https://github.com/audiflow/community/discussions/1",
        category: "bug",
        title: "Playback stops",
        name: "Taro",
        email: "taro@example.com",
        locale: "en",
        appVersion: "2.4.1",
        platform: "ios",
        createdAt: "2026-12-31T12:00:00.000Z",
      },
    ]);
    expect(gateway.rateLimits.attempts).toEqual([
      { ipHash: "hash:203.0.113.7", atMs: Date.UTC(2026, 11, 31, 12) },
    ]);

    await Promise.all(gateway.pending);
    expect(gateway.followUp.seen).toHaveLength(1);
    expect(gateway.followUp.seen[0]).toMatchObject({ postId: "post-1", hasEmail: true });
    expect(JSON.stringify(gateway.followUp.seen)).not.toContain("taro@example.com");
  });

  it("re-renders invalid input with errors and kept values, without calling services", async () => {
    const gateway = testGateway();
    const response = await handleRequest(
      postForm({ ...submission, title: "", email: "nope", lang: "ja" }),
      gateway.deps,
    );
    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain("入力内容を確認してください。");
    expect(page).toContain('value="nope"');
    expect(page).toContain("Playback stops after ten minutes on CarPlay.</textarea>");
    expect(gateway.verifier.calls).toHaveLength(0);
    expect(gateway.publisher.created).toHaveLength(0);
  });

  it("asks for the human check when the token is missing or rejected", async () => {
    const missing = testGateway();
    const { "cf-turnstile-response": _, ...withoutToken } = submission;
    const first = await handleRequest(postForm(withoutToken), missing.deps);
    expect(first.status).toBe(400);
    expect(await first.text()).toContain("The spam check did not pass.");

    const rejected = testGateway({ verifier: new FakeVerifier(false) });
    const second = await handleRequest(postForm(submission), rejected.deps);
    expect(second.status).toBe(403);
    expect(rejected.publisher.created).toHaveLength(0);
    expect(rejected.rateLimits.attempts).toHaveLength(0);
  });

  it("rate-limits an address after the hourly allowance", async () => {
    const gateway = testGateway();
    for (let i = 0; i < 5; i += 1) {
      expect((await handleRequest(postForm(submission), gateway.deps)).status).toBe(200);
    }
    const blocked = await handleRequest(postForm(submission), gateway.deps);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("3600");
    expect(await blocked.text()).toContain("Please try again later.");
    expect(gateway.publisher.created).toHaveLength(5);

    const other = await handleRequest(
      postForm(submission, { "CF-Connecting-IP": "198.51.100.1" }),
      gateway.deps,
    );
    expect(other.status).toBe(200);
  });

  it("keeps the poster's input when GitHub fails", async () => {
    const gateway = testGateway({ publisher: new FakePublisher(new Error("HTTP 502")) });
    const response = await handleRequest(postForm(submission), gateway.deps);
    expect(response.status).toBe(502);
    const page = await response.text();
    expect(page).toContain("We could not post your message right now.");
    expect(page).toContain('value="Playback stops"');
    expect(page).toContain('value="taro@example.com"');
    expect(page).toContain("Playback stops after ten minutes on CarPlay.</textarea>");
    expect(gateway.posts.posts).toHaveLength(0);
  });

  it("shows the same friendly error when setup is incomplete or Turnstile is down", async () => {
    const unconfigured = testGateway();
    unconfigured.deps.services = () => {
      throw new ConfigurationError("GITHUB_APP_ID is not set");
    };
    expect((await handleRequest(postForm(submission), unconfigured.deps)).status).toBe(503);

    const down = testGateway({ verifier: new FakeVerifier(new Error("unreachable")) });
    const response = await handleRequest(postForm(submission), down.deps);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('value="Playback stops"');
  });

  it("still thanks the poster when storing the post fails", async () => {
    const gateway = testGateway();
    gateway.services.posts = {
      save: async () => {
        throw new Error("D1 down");
      },
    };
    const response = await handleRequest(postForm(submission), gateway.deps);
    expect(response.status).toBe(200);
    expect(gateway.publisher.created).toHaveLength(1);
  });

  it("refuses oversized bodies before parsing", async () => {
    const { deps } = testGateway();
    const request = new Request(`${origin}/`, {
      method: "POST",
      body: "x",
      headers: { "Content-Length": String(1024 * 1024), "Content-Type": "text/plain" },
    });
    expect((await handleRequest(request, deps)).status).toBe(413);
  });
});

describe("AI follow-up isolation", () => {
  it("thanks the poster before triage runs, and a triage failure changes nothing", async () => {
    const gateway = testGateway();
    const commenter = new FakeCommenter();
    const drafts = new InMemoryDraftRepository();
    const triager = new FakeTriager(new TriageError("Reply is not JSON"));
    gateway.services.followUps = [
      aiReplyFollowUp(() => ({
        grounding: new FakeGrounding(),
        duplicates: new FakeDuplicates(),
        triager,
        commenter,
        drafts,
        notifier: { draftCreated: async () => {} },
        now: () => 0,
        newId: () => "draft-1",
      })),
      gateway.followUp,
    ];

    const response = await handleRequest(postForm(submission), gateway.deps);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("discussions/1");
    // The response exists before the follow-ups were awaited.
    expect(gateway.pending).toHaveLength(1);

    await expect(Promise.all(gateway.pending)).resolves.toBeDefined();
    expect(triager.inputs).toHaveLength(1);
    expect(commenter.comments).toEqual([]);
    expect(drafts.drafts).toEqual([]);
    expect(gateway.followUp.seen).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith(
      "follow-up ai-reply failed for post post-1",
      expect.any(TriageError),
    );
  });
});
