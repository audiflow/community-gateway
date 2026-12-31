/** Submission attempts per hashed client address. */
export interface RateLimitStore {
  /** Attempt times (epoch ms) at or after `sinceMs`. */
  attemptsSince(ipHash: string, sinceMs: number): Promise<number[]>;
  /** Records an attempt and drops rows older than `pruneBeforeMs` from every address. */
  recordAttempt(ipHash: string, atMs: number, pruneBeforeMs: number): Promise<void>;
}

export class D1RateLimitStore implements RateLimitStore {
  constructor(private readonly db: D1Database) {}

  async attemptsSince(ipHash: string, sinceMs: number): Promise<number[]> {
    const { results } = await this.db
      .prepare(
        "SELECT attempted_at FROM rate_limit_attempts WHERE ip_hash = ? AND ? <= attempted_at",
      )
      .bind(ipHash, sinceMs)
      .all<{ attempted_at: number }>();
    return results.map((row) => row.attempted_at);
  }

  async recordAttempt(ipHash: string, atMs: number, pruneBeforeMs: number): Promise<void> {
    // Pruning on write keeps the table bounded without a cron trigger.
    await this.db.batch([
      this.db
        .prepare("INSERT INTO rate_limit_attempts (ip_hash, attempted_at) VALUES (?, ?)")
        .bind(ipHash, atMs),
      this.db.prepare("DELETE FROM rate_limit_attempts WHERE attempted_at < ?").bind(pruneBeforeMs),
    ]);
  }
}
