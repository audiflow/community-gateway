import type { Confidence, TriageKind } from "../ai/triage";
import type { Locale } from "../domain";

export const draftStatuses = ["pending", "approved", "discarded", "auto_posted"] as const;
export type DraftStatus = (typeof draftStatuses)[number];

export interface DraftRecord {
  id: string;
  postId: string;
  /** GraphQL node id of the discussion the reply goes under. */
  discussionId: string;
  kind: TriageKind;
  confidence: Confidence;
  language: Locale;
  /** Markdown without the AI label or the reviewed footer; those are added when posting. */
  body: string;
  duplicateOf: number | null;
  status: DraftStatus;
  /** ISO 8601. */
  createdAt: string;
  decidedAt?: string;
  postedCommentUrl?: string;
}

/** A pending draft with what the owner needs to judge it. */
export interface PendingDraft extends DraftRecord {
  postTitle: string;
  discussionUrl: string;
}

/** AI replies waiting for the owner, and a record of those already posted. */
export interface DraftRepository {
  save(draft: DraftRecord): Promise<void>;
  /** Oldest first, so nothing waits forever behind newer posts. */
  listPending(limit: number): Promise<PendingDraft[]>;
  findPending(id: string): Promise<PendingDraft | undefined>;
  /**
   * Moves a pending draft to approved before its comment is posted; false when it was no
   * longer pending. Claiming first means two approvals (a double click, two tabs) cannot
   * post the comment twice.
   */
  claimForApproval(id: string, decidedAt: string): Promise<boolean>;
  /** Stores the posted text and the comment link of a claimed draft. */
  recordPosted(id: string, body: string, commentUrl: string): Promise<void>;
  /** Returns a claimed draft to pending after its comment could not be posted. */
  releaseClaim(id: string): Promise<void>;
  /** False when the draft was no longer pending. */
  discard(id: string, decidedAt: string): Promise<boolean>;
}

interface DraftRow {
  id: string;
  post_id: string;
  discussion_node_id: string;
  kind: TriageKind;
  confidence: Confidence;
  language: Locale;
  body: string;
  duplicate_of: number | null;
  status: DraftStatus;
  created_at: string;
  decided_at: string | null;
  posted_comment_url: string | null;
  title: string;
  discussion_url: string;
}

const pendingSelect = `SELECT d.*, p.title, p.discussion_url
  FROM drafts d JOIN posts p ON p.id = d.post_id
  WHERE d.status = 'pending'`;

export class D1DraftRepository implements DraftRepository {
  constructor(private readonly db: D1Database) {}

  async save(draft: DraftRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO drafts (id, post_id, discussion_node_id, kind, confidence, language, body,
           duplicate_of, status, created_at, decided_at, posted_comment_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        draft.id,
        draft.postId,
        draft.discussionId,
        draft.kind,
        draft.confidence,
        draft.language,
        draft.body,
        draft.duplicateOf,
        draft.status,
        draft.createdAt,
        draft.decidedAt ?? null,
        draft.postedCommentUrl ?? null,
      )
      .run();
  }

  async listPending(limit: number): Promise<PendingDraft[]> {
    const { results } = await this.db
      .prepare(`${pendingSelect} ORDER BY d.created_at, d.id LIMIT ?`)
      .bind(limit)
      .all<DraftRow>();
    return results.map(toPendingDraft);
  }

  async findPending(id: string): Promise<PendingDraft | undefined> {
    const row = await this.db.prepare(`${pendingSelect} AND d.id = ?`).bind(id).first<DraftRow>();
    return row ? toPendingDraft(row) : undefined;
  }

  async claimForApproval(id: string, decidedAt: string): Promise<boolean> {
    return this.decide(id, "approved", decidedAt);
  }

  async recordPosted(id: string, body: string, commentUrl: string): Promise<void> {
    await this.db
      .prepare("UPDATE drafts SET body = ?, posted_comment_url = ? WHERE id = ?")
      .bind(body, commentUrl, id)
      .run();
  }

  async releaseClaim(id: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE drafts SET status = 'pending', decided_at = NULL
         WHERE id = ? AND status = 'approved' AND posted_comment_url IS NULL`,
      )
      .bind(id)
      .run();
  }

  async discard(id: string, decidedAt: string): Promise<boolean> {
    return this.decide(id, "discarded", decidedAt);
  }

  private async decide(id: string, status: DraftStatus, decidedAt: string): Promise<boolean> {
    const result = await this.db
      .prepare("UPDATE drafts SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .bind(status, decidedAt, id)
      .run();
    return result.meta.changes === 1;
  }
}

function toPendingDraft(row: DraftRow): PendingDraft {
  const draft: PendingDraft = {
    id: row.id,
    postId: row.post_id,
    discussionId: row.discussion_node_id,
    kind: row.kind,
    confidence: row.confidence,
    language: row.language,
    body: row.body,
    duplicateOf: row.duplicate_of,
    status: row.status,
    createdAt: row.created_at,
    postTitle: row.title,
    discussionUrl: row.discussion_url,
  };
  if (row.decided_at !== null) draft.decidedAt = row.decided_at;
  if (row.posted_comment_url !== null) draft.postedCommentUrl = row.posted_comment_url;
  return draft;
}
