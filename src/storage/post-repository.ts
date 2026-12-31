import type { Category, Locale, Platform } from "../domain";

export interface PostRecord {
  id: string;
  discussionId: string;
  discussionUrl: string;
  category: Category;
  title: string;
  name?: string;
  /** Private: the only copy of the poster's address. Never sent to GitHub. */
  email?: string;
  locale: Locale;
  appVersion?: string;
  platform?: Platform;
  /** ISO 8601. */
  createdAt: string;
}

/** Posts made through the form; later email and triage PRs read them by id. */
export interface PostRepository {
  save(post: PostRecord): Promise<void>;
}

export class D1PostRepository implements PostRepository {
  constructor(private readonly db: D1Database) {}

  async save(post: PostRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO posts (id, discussion_node_id, discussion_url, category, title, name, email,
           locale, app_version, platform, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        post.id,
        post.discussionId,
        post.discussionUrl,
        post.category,
        post.title,
        post.name ?? null,
        post.email ?? null,
        post.locale,
        post.appVersion ?? null,
        post.platform ?? null,
        post.createdAt,
      )
      .run();
  }
}
