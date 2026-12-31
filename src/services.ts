import Anthropic from "@anthropic-ai/sdk";
import {
  type AccessJwk,
  CloudflareAccessKeys,
  CloudflareAccessVerifier,
  parseAccessConfig,
} from "./admin/access";
import type { AdminServices } from "./admin/admin-handler";
import { CsrfTokens } from "./admin/csrf";
import { type AiReplyServices, aiReplyFollowUp } from "./ai/ai-reply-follow-up";
import { GitHubDiscussionSearch } from "./ai/duplicates";
import { GitHubRawDocuments, type GroundingDocument } from "./ai/grounding";
import { SonnetTriager } from "./ai/sonnet-triager";
import { TtlCache } from "./cache";
import { parseCategorySlugs, parseRepository } from "./config";
import { ConfigurationError, requireSecret, type WorkerEnv } from "./env";
import { silentDraftNotifier } from "./follow-up/seams";
import type { SubmissionServices } from "./handler";
import { GitHubAppTokenProvider } from "./posting/github-app-auth";
import { GitHubDiscussionPublisher } from "./posting/github-discussion-publisher";
import { GitHubGraphqlClient } from "./posting/github-graphql";
import { createIpHasher } from "./rate-limit/ip-hash";
import { TurnstileVerifier } from "./spam/turnstile";
import { D1DraftRepository } from "./storage/draft-repository";
import { D1PostRepository } from "./storage/post-repository";
import { D1RateLimitStore } from "./storage/rate-limit-store";

// Module scope, so these outlive a request and are shared by the isolate's requests.
const groundingCache = new TtlCache<readonly GroundingDocument[]>();
const accessKeysCache = new TtlCache<readonly AccessJwk[]>();

// ctx.waitUntil work is cut off 30 seconds after the response, so one attempt with a
// deadline beats retries that would be killed anyway.
const anthropicTimeoutMs = 25_000;

/**
 * Production wiring, built once per request so caches (installation token, category ids)
 * live exactly as long as the request. Throws ConfigurationError when setup is incomplete.
 */
export function createSubmissionServices(env: WorkerEnv): SubmissionServices {
  const tokens = githubTokens(env);
  const repository = parseRepository(env.COMMUNITY_REPOSITORY);
  const publisher = new GitHubDiscussionPublisher(
    tokens,
    repository,
    parseCategorySlugs(env.DISCUSSION_CATEGORY_SLUGS),
  );
  const aiServices = (): AiReplyServices => {
    const apiKey = requireSecret(env.ANTHROPIC_API_KEY, "ANTHROPIC_API_KEY");
    const client = new Anthropic({ apiKey, timeout: anthropicTimeoutMs, maxRetries: 0 });
    return {
      grounding: new GitHubRawDocuments(groundingCache, () => Date.now()),
      duplicates: new GitHubDiscussionSearch(new GitHubGraphqlClient(tokens), repository),
      triager: new SonnetTriager(client.beta.messages),
      commenter: publisher,
      drafts: new D1DraftRepository(env.DB),
      notifier: silentDraftNotifier,
      now: () => Date.now(),
      newId: () => crypto.randomUUID(),
    };
  };
  return {
    verifier: new TurnstileVerifier(env.TURNSTILE_SECRET_KEY),
    publisher,
    posts: new D1PostRepository(env.DB),
    rateLimits: new D1RateLimitStore(env.DB),
    hashIp: createIpHasher(env.IP_HASH_SALT),
    // Email confirmation and the preset hand-off are added here in later PRs.
    followUps: [aiReplyFollowUp(aiServices)],
  };
}

/**
 * Undefined while ACCESS_TEAM_DOMAIN or ACCESS_AUD is empty. Throws ConfigurationError
 * when Access is configured but ADMIN_CSRF_KEY is not, which the handler turns into 404.
 */
export function createAdminServices(env: WorkerEnv): AdminServices | undefined {
  const access = parseAccessConfig(env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
  if (!access) return undefined;
  const csrfKey = requireSecret(env.ADMIN_CSRF_KEY, "ADMIN_CSRF_KEY");
  if (csrfKey.length < 32) {
    throw new ConfigurationError("ADMIN_CSRF_KEY must be at least 32 characters");
  }
  const now = () => Date.now();
  return {
    access: new CloudflareAccessVerifier(
      access,
      new CloudflareAccessKeys(access.teamDomain, accessKeysCache, now),
      now,
    ),
    csrf: new CsrfTokens(csrfKey),
    drafts: new D1DraftRepository(env.DB),
    commenter: () =>
      new GitHubDiscussionPublisher(
        githubTokens(env),
        parseRepository(env.COMMUNITY_REPOSITORY),
        parseCategorySlugs(env.DISCUSSION_CATEGORY_SLUGS),
      ),
    now,
  };
}

function githubTokens(env: WorkerEnv): GitHubAppTokenProvider {
  return new GitHubAppTokenProvider(
    requireSecret(env.GITHUB_APP_ID, "GITHUB_APP_ID"),
    requireSecret(env.GITHUB_APP_INSTALLATION_ID, "GITHUB_APP_INSTALLATION_ID"),
    requireSecret(env.GITHUB_APP_PRIVATE_KEY, "GITHUB_APP_PRIVATE_KEY"),
  );
}
