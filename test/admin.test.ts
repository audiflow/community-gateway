import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudflareAccessVerifier } from "../src/admin/access";
import type { AdminServices } from "../src/admin/admin-handler";
import { CsrfTokens } from "../src/admin/csrf";
import { ConfigurationError } from "../src/env";
import { handleRequest } from "../src/handler";
import type { DraftRecord } from "../src/storage/draft-repository";
import { aud, claims, nowMs, staticKeys, teamDomain, testSigner } from "./access-jwt";
import { FakeAccess, FakeCommenter, InMemoryDraftRepository, testGateway } from "./fakes";

const origin = "https://community-gateway-dev.reedom.workers.dev";
const owner = { email: "owner@example.com" };
const csrfKey = "csrf-test-key-0123456789abcdef0123456789";

const draft: DraftRecord = {
  id: "11111111-2222-3333-4444-555555555555",
  postId: "post-1",
  discussionId: "D_1",
  kind: "bug_report",
  confidence: "medium",
  language: "en",
  body: "Thanks for the report. <b>Which</b> device?",
  duplicateOf: 4,
  status: "pending",
  createdAt: "2026-12-31T11:00:00.000Z",
};

function setup(options: { access?: AdminServices["access"]; commenter?: FakeCommenter } = {}) {
  const drafts = new InMemoryDraftRepository();
  drafts.drafts.push({ ...draft });
  drafts.posts.set("post-1", {
    title: "Crash <script>alert(1)</script>",
    discussionUrl: "https://github.com/audiflow/community/discussions/9",
  });
  const commenter = options.commenter ?? new FakeCommenter();
  const csrf = new CsrfTokens(csrfKey);
  const admin: AdminServices = {
    access: options.access ?? new FakeAccess(owner),
    csrf,
    drafts,
    commenter: () => commenter,
    now: () => nowMs,
  };
  const gateway = testGateway();
  gateway.deps.admin = () => admin;
  return { deps: gateway.deps, drafts, commenter, csrf };
}

async function post(
  deps: ReturnType<typeof setup>["deps"],
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = { Origin: origin },
): Promise<Response> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return handleRequest(
    new Request(`${origin}${path}`, { method: "POST", body: form, headers }),
    deps,
  );
}

const approvePath = `/admin/drafts/${draft.id}/approve`;
const discardPath = `/admin/drafts/${draft.id}/discard`;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/admin availability", () => {
  it("is a 404 while Access is not configured", async () => {
    const { deps } = testGateway();
    expect((await handleRequest(new Request(`${origin}/admin`), deps)).status).toBe(404);
    expect(
      (await handleRequest(new Request(`${origin}/admin/drafts/x/approve`), deps)).status,
    ).toBe(404);
  });

  it("is a 404 when the setup is half done", async () => {
    const { deps } = testGateway();
    deps.admin = () => {
      throw new ConfigurationError("ADMIN_CSRF_KEY is not set");
    };
    expect((await handleRequest(new Request(`${origin}/admin`), deps)).status).toBe(404);
  });

  it("refuses requests without an Access identity", async () => {
    const { deps, drafts } = setup({ access: new FakeAccess(undefined) });
    expect((await handleRequest(new Request(`${origin}/admin`), deps)).status).toBe(403);
    expect((await post(deps, discardPath, { csrf: "x" })).status).toBe(403);
    expect(drafts.drafts[0]?.status).toBe("pending");
  });

  it("verifies the real Access JWT end to end", async () => {
    const signer = await testSigner();
    const access = new CloudflareAccessVerifier(
      { teamDomain, aud },
      staticKeys(signer.jwk),
      () => nowMs,
    );
    const { deps } = setup({ access });
    const token = await signer.sign(claims());
    const ok = await handleRequest(
      new Request(`${origin}/admin`, { headers: { "Cf-Access-Jwt-Assertion": token } }),
      deps,
    );
    expect(ok.status).toBe(200);
    const wrongAud = await signer.sign(claims({ aud: ["other"] }));
    const refused = await handleRequest(
      new Request(`${origin}/admin`, { headers: { "Cf-Access-Jwt-Assertion": wrongAud } }),
      deps,
    );
    expect(refused.status).toBe(403);
  });
});

describe("GET /admin", () => {
  it("lists pending drafts with the post, escaped, and no scripts allowed", async () => {
    const { deps } = setup();
    const response = await handleRequest(new Request(`${origin}/admin`), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(response.headers.get("Content-Security-Policy")).not.toContain("script-src");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const page = await response.text();
    expect(page).toContain('href="https://github.com/audiflow/community/discussions/9"');
    expect(page).toContain("Crash &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).not.toContain("<script>");
    expect(page).toContain("Thanks for the report. &lt;b&gt;Which&lt;/b&gt; device?</textarea>");
    expect(page).toContain("may duplicate #4");
    expect(page).toMatch(/name="csrf" value="\d+\.[A-Za-z0-9_-]+"/);
  });

  it("allows only GET on the list", async () => {
    const { deps } = setup();
    const response = await handleRequest(new Request(`${origin}/admin`, { method: "POST" }), deps);
    expect(response.status).toBe(405);
  });
});

describe("POST /admin/drafts/:id/approve", () => {
  it("posts the edited reply with the reviewed footer and no AI label", async () => {
    const { deps, drafts, commenter, csrf } = setup();
    const token = await csrf.issue(owner.email, nowMs);
    const response = await post(deps, approvePath, {
      csrf: token,
      body: "Edited reply @someone\r\n",
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/admin");
    expect(commenter.comments).toHaveLength(1);
    expect(commenter.comments[0]?.discussionId).toBe("D_1");
    expect(commenter.comments[0]?.body).toContain("Edited reply @\u200bsomeone");
    expect(commenter.comments[0]?.body).toContain("_Reviewed by the audiflow team._");
    expect(commenter.comments[0]?.body).not.toContain("written by AI");
    expect(drafts.drafts[0]).toMatchObject({
      status: "approved",
      body: "Edited reply @someone",
      decidedAt: "2026-12-31T12:00:00.000Z",
      postedCommentUrl: "https://github.com/audiflow/community/discussions/1#discussioncomment-1",
    });
  });

  it("posts only once when approved twice", async () => {
    const { deps, commenter, csrf } = setup();
    const token = await csrf.issue(owner.email, nowMs);
    expect((await post(deps, approvePath, { csrf: token, body: "Reply" })).status).toBe(303);
    expect((await post(deps, approvePath, { csrf: token, body: "Reply" })).status).toBe(409);
    expect(commenter.comments).toHaveLength(1);
  });

  it("keeps the draft pending when GitHub refuses the comment", async () => {
    const { deps, drafts, csrf } = setup({ commenter: new FakeCommenter(new Error("HTTP 502")) });
    const token = await csrf.issue(owner.email, nowMs);
    expect((await post(deps, approvePath, { csrf: token, body: "Reply" })).status).toBe(502);
    expect(drafts.drafts[0]?.status).toBe("pending");
    expect(drafts.drafts[0]?.decidedAt).toBeUndefined();
  });

  it("refuses an empty reply", async () => {
    const { deps, commenter, csrf } = setup();
    const token = await csrf.issue(owner.email, nowMs);
    expect((await post(deps, approvePath, { csrf: token, body: "  " })).status).toBe(422);
    expect(commenter.comments).toEqual([]);
  });

  it.each([
    ["a missing CSRF token", {}, { Origin: origin }],
    ["a CSRF token for someone else", { csrfFor: "other@example.com" }, { Origin: origin }],
    ["a foreign Origin", { csrfFor: owner.email }, { Origin: "https://evil.example" }],
    ["no Origin", { csrfFor: owner.email }, {}],
  ] as const)("refuses %s", async (_name, options, headers) => {
    const { deps, drafts, commenter, csrf } = setup();
    const fields: Record<string, string> = { body: "Reply" };
    if ("csrfFor" in options) fields.csrf = await csrf.issue(options.csrfFor, nowMs);
    const response = await post(deps, approvePath, fields, headers);
    expect(response.status).toBe(403);
    expect(commenter.comments).toEqual([]);
    expect(drafts.drafts[0]?.status).toBe("pending");
  });

  it("returns 404 for unknown paths and 405 for GET on actions", async () => {
    const { deps } = setup();
    expect(
      (await handleRequest(new Request(`${origin}/admin/drafts/a.b/approve`), deps)).status,
    ).toBe(404);
    expect((await handleRequest(new Request(`${origin}/admin/other`), deps)).status).toBe(404);
    expect((await handleRequest(new Request(`${origin}${approvePath}`), deps)).status).toBe(405);
  });
});

describe("POST /admin/drafts/:id/discard", () => {
  it("discards a pending draft without posting", async () => {
    const { deps, drafts, commenter, csrf } = setup();
    const token = await csrf.issue(owner.email, nowMs);
    const response = await post(deps, discardPath, { csrf: token });
    expect(response.status).toBe(303);
    expect(drafts.drafts[0]).toMatchObject({
      status: "discarded",
      decidedAt: "2026-12-31T12:00:00.000Z",
    });
    expect(commenter.comments).toEqual([]);
    expect((await post(deps, discardPath, { csrf: token })).status).toBe(409);
  });
});
