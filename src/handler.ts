import { type AdminServices, handleAdmin } from "./admin/admin-handler";
import type { FormValues, Locale } from "./domain";
import { type PostFollowUp, runFollowUps } from "./follow-up/seams";
import { type FormNotice, renderFormPage, renderThanksPage } from "./form/pages";
import { emptyValues, readFormValues, readPrefill, validate } from "./form/validation";
import { pickLocale } from "./i18n/locale";
import { discussionBody, discussionTitle } from "./posting/discussion-body";
import type { DiscussionPublisher } from "./posting/github-discussion-publisher";
import { decideRateLimit, longestWindowMs, rateLimitWindows } from "./rate-limit/rate-limit";
import type { HumanVerifier } from "./spam/turnstile";
import type { PostRecord, PostRepository } from "./storage/post-repository";
import type { RateLimitStore } from "./storage/rate-limit-store";

/** Services a submission needs; building them can fail when a secret is missing. */
export interface SubmissionServices {
  verifier: HumanVerifier;
  publisher: DiscussionPublisher;
  posts: PostRepository;
  rateLimits: RateLimitStore;
  hashIp(ip: string): Promise<string>;
  followUps: readonly PostFollowUp[];
}

export interface GatewayDeps {
  siteKey: string;
  /** Lazy so the form still renders while setup is incomplete. */
  services(): SubmissionServices;
  /** Undefined while Cloudflare Access is not configured, which keeps /admin a 404. */
  admin(): AdminServices | undefined;
  now(): number;
  newId(): string;
  waitUntil(promise: Promise<unknown>): void;
}

// The form has at most ~10,500 characters of text; 64 KiB leaves room for UTF-8 and the
// Turnstile token while refusing large bodies before they are parsed.
const maxFormBytes = 64 * 1024;
const turnstileField = "cf-turnstile-response";

const securityHeaders: Readonly<Record<string, string>> = {
  "Content-Type": "text/html; charset=utf-8",
  // Turnstile loads its script and iframe from challenges.cloudflare.com; nothing else
  // is external, and the form posts only to this Worker.
  "Content-Security-Policy":
    "default-src 'none'; script-src https://challenges.cloudflare.com; " +
    "frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; " +
    "form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  // Pages can hold the poster's own text; keep them out of shared caches.
  "Cache-Control": "no-store",
};

export async function handleRequest(request: Request, deps: GatewayDeps): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
    return routeAdmin(request, url, deps);
  }
  if (url.pathname !== "/") return notFound();
  if (request.method === "GET" || request.method === "HEAD") return showForm(request, url, deps);
  if (request.method === "POST") return submit(request, deps);
  return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, POST" } });
}

async function routeAdmin(request: Request, url: URL, deps: GatewayDeps): Promise<Response> {
  let admin: AdminServices | undefined;
  try {
    admin = deps.admin();
  } catch (error) {
    // Half-finished setup (Access vars without ADMIN_CSRF_KEY) must not expose anything.
    console.error("admin is misconfigured", error);
    return notFound();
  }
  if (!admin) return notFound();
  try {
    return await handleAdmin(request, url, admin);
  } catch (error) {
    console.error("admin request failed", error);
    return new Response("Service unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

function showForm(request: Request, url: URL, deps: GatewayDeps): Response {
  const locale = pickLocale(url.searchParams.get("lang"), request.headers.get("Accept-Language"));
  const values = readPrefill(url.searchParams);
  return page(renderFormPage({ locale, siteKey: deps.siteKey, values }), 200);
}

async function submit(request: Request, deps: GatewayDeps): Promise<Response> {
  const acceptLanguage = request.headers.get("Accept-Language");
  const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
  if (maxFormBytes < declaredLength) {
    return formWithNotice(deps, pickLocale(null, acceptLanguage), emptyValues, "badRequest", 413);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return formWithNotice(deps, pickLocale(null, acceptLanguage), emptyValues, "badRequest", 400);
  }
  const lang = form.get("lang");
  const locale = pickLocale(typeof lang === "string" ? lang : null, acceptLanguage);
  const values = readFormValues(form);

  const result = validate(values);
  if (!result.ok) {
    const html = renderFormPage({ locale, siteKey: deps.siteKey, values, errors: result.errors });
    return page(html, 422);
  }
  const token = form.get(turnstileField);
  if (typeof token !== "string" || token === "") {
    return formWithNotice(deps, locale, values, "humanCheckFailed", 400);
  }

  // Absent only outside Cloudflare (local tests); all such requests then share one bucket.
  const ip = request.headers.get("CF-Connecting-IP") ?? undefined;
  let services: SubmissionServices;
  try {
    services = deps.services();
    if (!(await services.verifier.verify(token, ip))) {
      return formWithNotice(deps, locale, values, "humanCheckFailed", 403);
    }
    const ipHash = await services.hashIp(ip ?? "unknown");
    const now = deps.now();
    const window = longestWindowMs(rateLimitWindows);
    const attempts = await services.rateLimits.attemptsSince(ipHash, now - window);
    const decision = decideRateLimit(attempts, now);
    if (!decision.allowed) {
      const response = formWithNotice(deps, locale, values, "rateLimited", 429);
      response.headers.set("Retry-After", String(decision.retryAfterSeconds));
      return response;
    }
    // Counted before posting so repeated GitHub failures cannot be used to hammer it.
    await services.rateLimits.recordAttempt(ipHash, now, now - window);
  } catch (error) {
    console.error("submission checks failed", error);
    return formWithNotice(deps, locale, values, "postFailed", 503);
  }

  const post = result.post;
  let discussion: Awaited<ReturnType<DiscussionPublisher["createDiscussion"]>>;
  try {
    discussion = await services.publisher.createDiscussion({
      category: post.category,
      title: discussionTitle(post),
      body: discussionBody(post),
    });
  } catch (error) {
    console.error("creating the discussion failed", error);
    return formWithNotice(deps, locale, values, "postFailed", 502);
  }

  const record: PostRecord = {
    id: deps.newId(),
    discussionId: discussion.id,
    discussionUrl: discussion.url,
    category: post.category,
    title: post.title,
    locale,
    createdAt: new Date(deps.now()).toISOString(),
  };
  if (post.name) record.name = post.name;
  if (post.email) record.email = post.email;
  if (post.appVersion) record.appVersion = post.appVersion;
  if (post.platform) record.platform = post.platform;
  try {
    await services.posts.save(record);
  } catch (error) {
    // The discussion is already public, so the poster still gets the thank-you page;
    // only the reply email (and its link to this post) is lost.
    console.error(`saving post ${record.id} for ${discussion.url} failed`, error);
  }

  deps.waitUntil(
    runFollowUps(services.followUps, {
      postId: record.id,
      discussion,
      category: post.category,
      title: post.title,
      body: post.body,
      locale,
      hasEmail: post.email !== undefined,
    }),
  );
  return page(renderThanksPage(locale, discussion.url, post.email !== undefined), 200);
}

function formWithNotice(
  deps: GatewayDeps,
  locale: Locale,
  values: FormValues,
  notice: FormNotice,
  status: number,
): Response {
  return page(renderFormPage({ locale, siteKey: deps.siteKey, values, notice }), status);
}

function page(body: string, status: number): Response {
  return new Response(body, { status, headers: securityHeaders });
}
