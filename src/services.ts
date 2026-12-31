import { parseCategorySlugs, parseRepository } from "./config";
import { requireSecret, type WorkerEnv } from "./env";
import type { SubmissionServices } from "./handler";
import { GitHubAppTokenProvider } from "./posting/github-app-auth";
import { GitHubDiscussionPublisher } from "./posting/github-discussion-publisher";
import { createIpHasher } from "./rate-limit/ip-hash";
import { TurnstileVerifier } from "./spam/turnstile";
import { D1PostRepository } from "./storage/post-repository";
import { D1RateLimitStore } from "./storage/rate-limit-store";

/**
 * Production wiring, built once per request so caches (installation token, category ids)
 * live exactly as long as the request. Throws ConfigurationError when setup is incomplete.
 */
export function createSubmissionServices(env: WorkerEnv): SubmissionServices {
  const tokens = new GitHubAppTokenProvider(
    requireSecret(env.GITHUB_APP_ID, "GITHUB_APP_ID"),
    requireSecret(env.GITHUB_APP_INSTALLATION_ID, "GITHUB_APP_INSTALLATION_ID"),
    requireSecret(env.GITHUB_APP_PRIVATE_KEY, "GITHUB_APP_PRIVATE_KEY"),
  );
  return {
    verifier: new TurnstileVerifier(env.TURNSTILE_SECRET_KEY),
    publisher: new GitHubDiscussionPublisher(
      tokens,
      parseRepository(env.COMMUNITY_REPOSITORY),
      parseCategorySlugs(env.DISCUSSION_CATEGORY_SLUGS),
    ),
    posts: new D1PostRepository(env.DB),
    rateLimits: new D1RateLimitStore(env.DB),
    hashIp: createIpHasher(env.IP_HASH_SALT),
    // Email confirmation and the preset hand-off are added here in later PRs. AI triage is
    // not one of them: it runs on the owner's Mac (mac-triage), never in the Worker.
    followUps: [],
  };
}
