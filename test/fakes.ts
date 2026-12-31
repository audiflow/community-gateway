import type { CreatedDiscussion } from "../src/domain";
import type { PostFollowUp, PublishedPost } from "../src/follow-up/seams";
import type { GatewayDeps, SubmissionServices } from "../src/handler";
import type {
  DiscussionPublisher,
  NewDiscussion,
} from "../src/posting/github-discussion-publisher";
import type { HumanVerifier } from "../src/spam/turnstile";
import type { PostRecord, PostRepository } from "../src/storage/post-repository";
import type { RateLimitStore } from "../src/storage/rate-limit-store";

export class FakeVerifier implements HumanVerifier {
  readonly calls: { token: string; remoteIp: string | undefined }[] = [];
  constructor(private readonly outcome: boolean | Error = true) {}

  async verify(token: string, remoteIp: string | undefined): Promise<boolean> {
    this.calls.push({ token, remoteIp });
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

export class FakePublisher implements DiscussionPublisher {
  readonly created: NewDiscussion[] = [];
  constructor(private readonly failure?: Error) {}

  async createDiscussion(discussion: NewDiscussion): Promise<CreatedDiscussion> {
    if (this.failure) throw this.failure;
    this.created.push(discussion);
    const number = this.created.length;
    return {
      id: `D_kw${number}`,
      url: `https://github.com/audiflow/community/discussions/${number}`,
    };
  }
}

export class InMemoryPostRepository implements PostRepository {
  readonly posts: PostRecord[] = [];
  async save(post: PostRecord): Promise<void> {
    this.posts.push(post);
  }
}

export class InMemoryRateLimitStore implements RateLimitStore {
  readonly attempts: { ipHash: string; atMs: number }[] = [];

  async attemptsSince(ipHash: string, sinceMs: number): Promise<number[]> {
    return this.attempts
      .filter((attempt) => attempt.ipHash === ipHash && sinceMs <= attempt.atMs)
      .map((attempt) => attempt.atMs);
  }

  async recordAttempt(ipHash: string, atMs: number, pruneBeforeMs: number): Promise<void> {
    this.attempts.push({ ipHash, atMs });
    const kept = this.attempts.filter((attempt) => pruneBeforeMs <= attempt.atMs);
    this.attempts.splice(0, this.attempts.length, ...kept);
  }
}

export class RecordingFollowUp implements PostFollowUp {
  readonly name = "recording";
  readonly seen: PublishedPost[] = [];
  async afterPublish(post: PublishedPost): Promise<void> {
    this.seen.push(post);
  }
}

export interface TestGateway {
  deps: GatewayDeps;
  services: SubmissionServices;
  verifier: FakeVerifier;
  publisher: FakePublisher;
  posts: InMemoryPostRepository;
  rateLimits: InMemoryRateLimitStore;
  followUp: RecordingFollowUp;
  pending: Promise<unknown>[];
}

export function testGateway(
  options: { verifier?: FakeVerifier; publisher?: FakePublisher; nowMs?: number } = {},
): TestGateway {
  const verifier = options.verifier ?? new FakeVerifier();
  const publisher = options.publisher ?? new FakePublisher();
  const posts = new InMemoryPostRepository();
  const rateLimits = new InMemoryRateLimitStore();
  const followUp = new RecordingFollowUp();
  const pending: Promise<unknown>[] = [];
  const services: SubmissionServices = {
    verifier,
    publisher,
    posts,
    rateLimits,
    hashIp: async (ip) => `hash:${ip}`,
    followUps: [followUp],
  };
  let ids = 0;
  const deps: GatewayDeps = {
    siteKey: "site-key-for-tests",
    services: () => services,
    now: () => options.nowMs ?? Date.UTC(2026, 11, 31, 12),
    newId: () => {
      ids += 1;
      return `post-${ids}`;
    },
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
  return { deps, services, verifier, publisher, posts, rateLimits, followUp, pending };
}
