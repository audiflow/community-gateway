-- One row per AI triage result. A pending row is a reply waiting for the owner on /admin;
-- auto_posted rows record answers Claude posted without review, so every AI comment can
-- be traced. status moves only from pending to approved or discarded. An approved row
-- without posted_comment_url is a comment being posted right now (or one whose posting
-- failed after the claim and was not released).
CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id),
  discussion_node_id TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('usage_question', 'bug_report', 'feature_request', 'preset_request', 'other')),
  confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  language TEXT NOT NULL CHECK (language IN ('en', 'ja')),
  body TEXT NOT NULL,
  duplicate_of INTEGER,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'discarded', 'auto_posted')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  posted_comment_url TEXT
);

CREATE INDEX drafts_by_status ON drafts (status, created_at);
CREATE INDEX drafts_by_post ON drafts (post_id);
