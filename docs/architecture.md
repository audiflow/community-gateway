# Architecture

## Request flow

`src/index.ts` builds the dependencies and calls `handleRequest` (`src/handler.ts`).
Only `/` exists: `GET` renders the form, `POST` submits it.

| Step | Where | What |
|---|---|---|
| 1 Locale | `i18n/locale.ts` | `lang` field or parameter, then Accept-Language, then English |
| 2 Parse | `handler.ts` | Bodies over 64 KiB are refused before parsing |
| 3 Validate | `form/validation.ts` | Lengths in code points, email shape, version characters; errors re-render the form with the values kept (422) |
| 4 Human check | `spam/turnstile.ts` `HumanVerifier` | Turnstile siteverify with the token and client IP |
| 5 Rate limit | `rate-limit/`, `storage/rate-limit-store.ts` | Salted SHA-256 of the IP; attempts in the last hour and day decide (429 with Retry-After) |
| 6 Publish | `posting/` `DiscussionPublisher` | GitHub App token, category id by slug, GraphQL `createDiscussion` |
| 7 Store | `storage/post-repository.ts` `PostRepository` | One `posts` row, the only place the email lives |
| 8 Follow-ups | `follow-up/seams.ts` | `PostFollowUp`s run in `ctx.waitUntil`; none are registered yet |
| 9 Thanks | `form/pages.ts` | Link to the discussion |

## Design decisions

- **Server-rendered HTML, no framework.** Every page goes through the `html` tagged
  template, which escapes each interpolated value; markup is only ever composed from
  other `html` results. The CSP allows scripts and frames only from Turnstile's origin.
- **Validation runs before Turnstile.** A typo costs no siteverify call and keeps the
  poster's text. The Turnstile token is single-use, so every re-rendered form gets a new
  widget.
- **Rate-limit attempts are recorded before posting.** Retrying after a GitHub failure
  counts too, so failures cannot be used to hammer GitHub. Counting is not atomic across
  concurrent requests; a burst can exceed the limit by a few posts, which Turnstile and
  the daily window bound. Rows older than the longest window are pruned on each write.
- **Never the raw IP.** Only `SHA-256(IP_HASH_SALT + ":" + ip)` is stored. The salt is a
  secret because the IPv4 space is small enough to hash exhaustively.
- **The email never reaches GitHub.** It is not part of `NewDiscussion` or of
  `PublishedPost` (what follow-ups receive); only `posts.email` holds it. Tests assert
  that neither the GitHub calls nor the follow-ups see it.
- **Mentions are defused.** A zero-width space after every `@` in the title, body and
  footer keeps the form from pinging GitHub users through the App. Names are also
  Markdown-escaped so they cannot break out of the one-line footer.
- **Categories by slug, resolved at runtime.** `DISCUSSION_CATEGORY_SLUGS` keeps
  readable slugs in one place; one GraphQL query per request maps them to node ids. The
  slugs are placeholders until the categories exist (see README).
- **Failures keep the input.** GitHub, Turnstile or D1 being down, or a missing secret,
  re-renders the form with everything typed and a "try again later" notice (502/503). A
  failure to store the post after the discussion exists is logged and the poster still
  sees the thank-you page, since the post is already public; only the reply email is lost.
- **Secrets are optional at startup.** `createSubmissionServices` runs only on `POST`,
  so the form renders before setup is done; a missing secret is a `ConfigurationError`.
- **GitHub App auth** is ported from audiflow-preset-curator: an RS256 JWT signed with
  WebCrypto (PKCS#8 key) is exchanged for a one-hour installation token. This Worker
  uses its own App, installed only on `audiflow/community` with Discussions write.

## AI triage (outside the Worker)

The Worker never calls Claude: it holds no AI key, has no review page and stores no
drafts. Triage runs on the owner's Mac with `claude -p` (`mac-triage/`, added in a
follow-up PR), which reads new discussions, drafts replies and keeps the drafts locally
until the owner approves them. Keeping the model and the review queue off the Worker means
no Claude call is tied to the 30-second `waitUntil` limit and no owner-only page has to
be exposed and protected on the public hostname.

Two modules stay in `src/ai/` for mac-triage to reuse, so the safety rules live in one
tested place:

- `ai/triage.ts`: the kinds (`usage_question`, `bug_report`, `feature_request`,
  `preset_request`, `other`), the confidences, the `Triage` shape and `decideReply`.
  Provisionally only `usage_question` with `high` confidence may be posted without
  review (`postNowKinds`, `postNowConfidences`).
- `ai/reply-text.ts`: `sanitizeReply` keeps links only to
  `https://github.com/audiflow/...` and `https://raw.githubusercontent.com/audiflow/...`,
  drops images, turns raw HTML into text, defuses `@` and caps the length; it also holds
  the provisional AI label (`aiAnswerLabels`) and reviewed footer (`reviewedFooters`).

## Seams for the remaining work

Each later integration implements `PostFollowUp` (`src/follow-up/seams.ts`) and is
added to `followUps` in `src/services.ts`. Follow-ups run after the response, each
failure is logged without affecting the others, and they receive `PublishedPost`
(post id, discussion id and URL, category, title, body, locale, whether an email exists).

1. **Email (Resend).** Confirms the subscription and sends reply notifications. It reads
   the address from `posts` by `postId`; nothing else receives it. Reply links,
   unsubscribe and bounce handling come with it, as does the retention policy (proposal:
   delete 180 days after the last activity).
2. **Preset hand-off.** `PresetRequestHandoff` plus `presetRequestFollowUp`, which
   forwards only `preset` posts. The implementation will hand the request to
   audiflow-preset-curator, which opens the PR and links it from the discussion.

## State (D1)

See `migrations/0001_initial.sql`: `posts` (one row per discussion, nullable `email`)
and `rate_limit_attempts` (`ip_hash`, `attempted_at` in epoch ms).
