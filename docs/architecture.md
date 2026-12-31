# Architecture

## Request flow

`src/index.ts` builds the dependencies and calls `handleRequest` (`src/handler.ts`).
`/` serves the form (`GET` renders it, `POST` submits it); `/admin` is the owner review
page (see below). Everything else is a 404.

| Step | Where | What |
|---|---|---|
| 1 Locale | `i18n/locale.ts` | `lang` field or parameter, then Accept-Language, then English |
| 2 Parse | `handler.ts` | Bodies over 64 KiB are refused before parsing |
| 3 Validate | `form/validation.ts` | Lengths in code points, email shape, version characters; errors re-render the form with the values kept (422) |
| 4 Human check | `spam/turnstile.ts` `HumanVerifier` | Turnstile siteverify with the token and client IP |
| 5 Rate limit | `rate-limit/`, `storage/rate-limit-store.ts` | Salted SHA-256 of the IP; attempts in the last hour and day decide (429 with Retry-After) |
| 6 Publish | `posting/` `DiscussionPublisher` | GitHub App token, category id by slug, GraphQL `createDiscussion` |
| 7 Store | `storage/post-repository.ts` `PostRepository` | One `posts` row, the only place the email lives |
| 8 Follow-ups | `follow-up/seams.ts` | `PostFollowUp`s run in `ctx.waitUntil`; the AI reply (`ai/ai-reply-follow-up.ts`) is registered |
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

## AI triage and replies

`aiReplyFollowUp` runs after the thank-you page is returned, so nothing it does can
change or delay the poster's response; a failure is logged by `runFollowUps`.

| Step | Where | What |
|---|---|---|
| 1 Grounding | `ai/grounding.ts` `GroundingSource` | The FR docs of audiflow/audiflow (fixed list in `groundingFiles`, without the historical voice commands spec) and the preset README and overview, from raw.githubusercontent.com, cached per isolate for an hour (a minute after a partial load) |
| 2 Selection | `selectDocuments` | Documents ranked by word overlap with the post (Latin words, Japanese two-character windows), at most 16k characters each and 60k in total |
| 3 Duplicates | `ai/duplicates.ts` `DuplicateFinder` | GraphQL `search` over the community repository's discussions with up to six words from the title, top five, the new discussion excluded |
| 4 Triage | `ai/sonnet-triager.ts` `Triager` | One `claude-sonnet-5-6` call with structured output: kind, confidence, language, answer, draft reply, duplicate number (0 for none) |
| 5 Decision | `ai/triage.ts` `decideReply` | Post now, or store a draft |
| 6a Post now | `DiscussionCommenter` | `addDiscussionComment` with the AI label on top; recorded as an `auto_posted` draft row |
| 6b Draft | `DraftRepository`, `DraftNotifier` | A `pending` row for `/admin`; the notifier is silent until the email PR |

Grounding and the duplicate search are best effort: if either fails, triage runs without
it. A missing `ANTHROPIC_API_KEY` logs a `ConfigurationError` and skips the follow-up.
The SDK call has a 25-second timeout and no retries because `waitUntil` work is cut off
30 seconds after the response; if triage turns out slower than that in practice, it should
move to a Queue or Workflow behind the same `PostFollowUp` seam.

### Decision rule (provisional)

Only `usage_question` with `high` confidence is posted without review
(`postNowKinds`, `postNowConfidences`). Bug reports, feature requests, preset requests,
`other`, and usage questions at `medium` or `low` become drafts. A preset request gets a
draft like any other kind; the curator hand-off stays a separate, later follow-up.

The AI label (`aiAnswerLabels`) and the reviewed footer (`reviewedFooters`) in
`ai/reply-text.ts` are provisional wording. The label is in the language the model
detected (`ja` or `en`), which the reply is written in.

### Prompt-injection defenses

- The system prompt says that everything inside `<documentation>`,
  `<existing_discussions>` and `<post>` is data, and that a post trying to instruct the
  model is `other` with `low` confidence, which always goes to the owner.
- `neutralize` rewrites `<post`, `</doc` and the other delimiter tags inside untrusted
  text, so a post cannot close its block or fake documentation.
- Structured output limits the reply to typed fields, and `parseTriage` checks every field
  again: unknown enums, missing fields, non-JSON, a refusal, an empty reply or one over
  4000 characters are a `TriageError`, and nothing is posted or stored.
- `duplicate_of` counts only when it names one of the offered candidates; the link in the
  reply is the URL GitHub returned, not text from the model.
- `sanitizeReply` keeps links only to `https://github.com/audiflow/...` and
  `https://raw.githubusercontent.com/audiflow/...` (others keep their text, bare URLs
  become "(link removed)"), drops images, turns raw HTML into text and defuses `@`.
- Search terms are only letters and digits, so a title cannot add qualifiers such as
  `repo:` to the duplicate search.
- The poster's email is not in `PublishedPost`, so it is never in the prompt.

## Owner review page

`/admin` (`admin/`) lists pending drafts with the post title and link; each has an
editable reply with **Approve and post** and **Discard**. Approving posts the edited text
with the reviewed footer and no AI label, through the same App.

- **Disabled until set up.** `createAdminServices` returns undefined while
  `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is empty, and throws when `ADMIN_CSRF_KEY` is
  missing; both make every `/admin` path a 404.
- **Cloudflare Access, verified in the Worker.** `CloudflareAccessVerifier` checks the
  `Cf-Access-Jwt-Assertion` JWT: RS256 only, signature against the team's JWKS
  (`https://<team domain>/cdn-cgi/access/certs`, cached for an hour, reloaded at most once
  a minute for an unknown `kid`), `aud` contains `ACCESS_AUD`, `iss` is the team domain,
  `exp`, `iat` and `nbf` with 60 seconds of skew, and an `email` (service tokens are
  refused). WebCrypto only.
- **CSRF.** Every form carries `<issued at>.<HMAC-SHA256(ADMIN_CSRF_KEY, email, issued at)>`,
  valid for two hours and only for the same Access email, and a POST must also carry an
  `Origin` equal to the Worker's own.
- **No double posts.** Approval first moves the draft from `pending` to `approved`
  (`claimForApproval`, a conditional UPDATE); a second click gets 409. If GitHub refuses
  the comment, the claim is released and the draft is pending again.
- **Pages** use the `html` template like the form; the CSP allows no scripts at all.

## Seams for the remaining work

Each later integration implements `PostFollowUp` (`src/follow-up/seams.ts`) and is
added to `followUps` in `src/services.ts`. Follow-ups run after the response, each
failure is logged without affecting the others, and they receive `PublishedPost`
(post id, discussion id and URL, category, title, body, locale, whether an email exists).

1. **Email (Resend).** Confirms the subscription and sends reply notifications. It reads
   the address from `posts` by `postId`; nothing else receives it. Reply links,
   unsubscribe and bounce handling come with it, as does the retention policy (proposal:
   delete 180 days after the last activity). It also implements `DraftNotifier`
   (`silentDraftNotifier` today) to tell the owner a draft is waiting on `/admin`.
2. **Preset hand-off.** `PresetRequestHandoff` plus `presetRequestFollowUp`, which
   forwards only `preset` posts. The implementation will hand the request to
   audiflow-preset-curator, which opens the PR and links it from the discussion.

## State (D1)

See `migrations/0001_initial.sql`: `posts` (one row per discussion, nullable `email`)
and `rate_limit_attempts` (`ip_hash`, `attempted_at` in epoch ms).
`migrations/0002_drafts.sql` adds `drafts`: one row per triage result, `post_id`
referencing `posts`, the discussion node id, kind, confidence, language, the reply
Markdown (without label or footer), `duplicate_of`, `status` (`pending`, `approved`,
`discarded`, or `auto_posted` for answers Claude posted itself), `created_at`,
`decided_at` and `posted_comment_url`. Because of the foreign key, a post whose `posts`
row failed to save gets no draft (the failure is logged).
