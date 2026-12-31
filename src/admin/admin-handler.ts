import { codePointLength, maxReviewedReplyLength, reviewedComment } from "../ai/reply-text";
import type { DiscussionCommenter } from "../posting/github-discussion-publisher";
import type { DraftRepository } from "../storage/draft-repository";
import type { AccessVerifier } from "./access";
import { renderAdminMessage, renderAdminPage } from "./admin-pages";
import type { CsrfTokens } from "./csrf";

export interface AdminServices {
  access: AccessVerifier;
  csrf: CsrfTokens;
  drafts: DraftRepository;
  /** Lazy so the list works even while the GitHub App secrets are missing. */
  commenter(): DiscussionCommenter;
  now(): number;
}

const maxListed = 50;
// Matches the UUIDs the follow-up assigns; anything else cannot be a draft.
const draftIdPattern = /^[A-Za-z0-9-]{1,64}$/;
const actionPath = /^\/admin\/drafts\/([^/]+)\/(approve|discard)$/;
const maxFormBytes = 128 * 1024;

const adminHeaders: Readonly<Record<string, string>> = {
  "Content-Type": "text/html; charset=utf-8",
  // No scripts at all: the page is plain forms.
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

/** /admin and its actions. The caller has checked that admin is enabled. */
export async function handleAdmin(
  request: Request,
  url: URL,
  services: AdminServices,
): Promise<Response> {
  const identity = await services.access.identify(request);
  if (!identity)
    return page(renderAdminMessage("Forbidden", "Sign in through Cloudflare Access."), 403);

  if (url.pathname === "/admin") {
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
    const [drafts, csrfToken] = await Promise.all([
      services.drafts.listPending(maxListed),
      services.csrf.issue(identity.email, services.now()),
    ]);
    return page(renderAdminPage({ email: identity.email, csrfToken, drafts }), 200);
  }

  const match = actionPath.exec(url.pathname);
  const id = match?.[1] ?? "";
  const action = match?.[2];
  if (!action || !draftIdPattern.test(id))
    return page(renderAdminMessage("Not found", "No such page."), 404);
  if (request.method !== "POST") return methodNotAllowed("POST");

  // Browsers always send Origin on form posts; a missing or foreign one is not our page.
  if (request.headers.get("Origin") !== url.origin) {
    return page(renderAdminMessage("Forbidden", "The request did not come from this page."), 403);
  }
  if (maxFormBytes < Number(request.headers.get("Content-Length") ?? "0")) {
    return page(renderAdminMessage("Too large", "The reply is too long."), 413);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return page(renderAdminMessage("Bad request", "The form could not be read."), 400);
  }
  const csrf = form.get("csrf");
  if (
    typeof csrf !== "string" ||
    !(await services.csrf.check(csrf, identity.email, services.now()))
  ) {
    return page(
      renderAdminMessage("Expired", "The page is out of date. Reload it and try again."),
      403,
    );
  }

  const draft = await services.drafts.findPending(id);
  if (!draft)
    return page(renderAdminMessage("Already decided", "This draft is no longer pending."), 409);
  const decidedAt = new Date(services.now()).toISOString();

  if (action === "discard") {
    if (!(await services.drafts.discard(id, decidedAt))) {
      return page(renderAdminMessage("Already decided", "This draft is no longer pending."), 409);
    }
    return backToList();
  }

  const edited = form.get("body");
  const body = typeof edited === "string" ? edited.replace(/\r\n/g, "\n").trim() : "";
  if (body === "" || maxReviewedReplyLength < codePointLength(body)) {
    return page(
      renderAdminMessage("Not posted", "The reply must be between 1 and 20,000 characters."),
      422,
    );
  }
  if (!(await services.drafts.claimForApproval(id, decidedAt))) {
    return page(renderAdminMessage("Already decided", "This draft is no longer pending."), 409);
  }
  let commentUrl: string;
  try {
    const comment = await services
      .commenter()
      .addComment(draft.discussionId, reviewedComment(body, draft.language));
    commentUrl = comment.url;
  } catch (error) {
    console.error(`posting approved draft ${id} failed`, error);
    await services.drafts.releaseClaim(id);
    return page(
      renderAdminMessage(
        "Not posted",
        "GitHub did not accept the comment. The draft is still pending; try again later.",
      ),
      502,
    );
  }
  try {
    await services.drafts.recordPosted(id, body, commentUrl);
  } catch (error) {
    // The comment is public and the draft is approved; only the link to it is missing.
    console.error(`recording approved draft ${id} as ${commentUrl} failed`, error);
  }
  return backToList();
}

function backToList(): Response {
  // 303 so a reload of the list does not resubmit the form.
  return new Response(null, {
    status: 303,
    headers: { Location: "/admin", "Cache-Control": "no-store" },
  });
}

function methodNotAllowed(allow: string): Response {
  return new Response("Method not allowed", { status: 405, headers: { Allow: allow } });
}

function page(body: string, status: number): Response {
  return new Response(body, { status, headers: adminHeaders });
}
