import type { AccessIdentity, AccessVerifier } from "../src/admin/access";
import type { DuplicateCandidate, DuplicateFinder } from "../src/ai/duplicates";
import type { GroundingDocument, GroundingSource } from "../src/ai/grounding";
import type { Triage, TriageInput, Triager } from "../src/ai/triage";
import type { CreatedDiscussion } from "../src/domain";
import type { PostFollowUp, PublishedPost } from "../src/follow-up/seams";
import type { GatewayDeps, SubmissionServices } from "../src/handler";
import type {
  DiscussionCommenter,
  DiscussionPublisher,
  NewDiscussion,
  PostedComment,
} from "../src/posting/github-discussion-publisher";
import type { HumanVerifier } from "../src/spam/turnstile";
import type { DraftRecord, DraftRepository, PendingDraft } from "../src/storage/draft-repository";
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
    admin: () => undefined,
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

export class FakeCommenter implements DiscussionCommenter {
  readonly comments: { discussionId: string; body: string }[] = [];
  constructor(private readonly failure?: Error) {}

  async addComment(discussionId: string, body: string): Promise<PostedComment> {
    if (this.failure) throw this.failure;
    this.comments.push({ discussionId, body });
    return {
      url: `https://github.com/audiflow/community/discussions/1#discussioncomment-${this.comments.length}`,
    };
  }
}

/** Drafts plus the posts they join, the way D1 joins them for the admin page. */
export class InMemoryDraftRepository implements DraftRepository {
  readonly drafts: DraftRecord[] = [];
  readonly posts = new Map<string, { title: string; discussionUrl: string }>();

  async save(draft: DraftRecord): Promise<void> {
    this.drafts.push({ ...draft });
  }

  async listPending(limit: number): Promise<PendingDraft[]> {
    return this.drafts
      .filter((draft) => draft.status === "pending")
      .slice(0, limit)
      .map((draft) => this.withPost(draft));
  }

  async findPending(id: string): Promise<PendingDraft | undefined> {
    const draft = this.drafts.find((d) => d.id === id && d.status === "pending");
    return draft ? this.withPost(draft) : undefined;
  }

  async claimForApproval(id: string, decidedAt: string): Promise<boolean> {
    return this.decide(id, "approved", decidedAt);
  }

  async recordPosted(id: string, body: string, commentUrl: string): Promise<void> {
    const draft = this.drafts.find((d) => d.id === id);
    if (!draft) return;
    draft.body = body;
    draft.postedCommentUrl = commentUrl;
  }

  async releaseClaim(id: string): Promise<void> {
    const draft = this.drafts.find((d) => d.id === id);
    if (draft?.status !== "approved" || draft.postedCommentUrl !== undefined) return;
    draft.status = "pending";
    delete draft.decidedAt;
  }

  async discard(id: string, decidedAt: string): Promise<boolean> {
    return this.decide(id, "discarded", decidedAt);
  }

  private decide(id: string, status: "approved" | "discarded", decidedAt: string): boolean {
    const draft = this.drafts.find((d) => d.id === id && d.status === "pending");
    if (!draft) return false;
    draft.status = status;
    draft.decidedAt = decidedAt;
    return true;
  }

  private withPost(draft: DraftRecord): PendingDraft {
    const post = this.posts.get(draft.postId) ?? { title: "(missing)", discussionUrl: "" };
    return { ...draft, postTitle: post.title, discussionUrl: post.discussionUrl };
  }
}

export class FakeTriager implements Triager {
  readonly inputs: TriageInput[] = [];
  constructor(private readonly outcome: Triage | Error) {}

  async triage(input: TriageInput): Promise<Triage> {
    this.inputs.push(input);
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

export class FakeGrounding implements GroundingSource {
  constructor(private readonly outcome: readonly GroundingDocument[] | Error = []) {}

  async documents(): Promise<readonly GroundingDocument[]> {
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

export class FakeDuplicates implements DuplicateFinder {
  constructor(private readonly outcome: readonly DuplicateCandidate[] | Error = []) {}

  async candidates(): Promise<readonly DuplicateCandidate[]> {
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

export class FakeAccess implements AccessVerifier {
  constructor(private readonly identity: AccessIdentity | undefined) {}

  async identify(): Promise<AccessIdentity | undefined> {
    return this.identity;
  }
}
