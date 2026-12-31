# community-gateway

Cloudflare Worker that lets anyone post to GitHub Discussions in `audiflow/community`
without a GitHub account: a server-rendered form, Turnstile, a per-IP rate limit, and a
GitHub App that creates the discussion. Part of the audiflow ecosystem with `audiflow`
(app, opens the form prefilled), `audiflow-preset-curator` (future preset hand-off),
and `audiflow-preset` (data).

## Responsibilities

- Serve the posting form (English and Japanese) and validate submissions server-side
- Stop spam: Turnstile verification and per-IP rate limits (salted IP hashes in D1)
- Create discussions through this repository's own GitHub App, with a form footer
- Keep the poster's email in D1 only; it never goes to GitHub

## Non-responsibilities (yet)

- Email (Resend) and the preset hand-off: later PRs plug into the seams in
  `src/follow-up/seams.ts`
- AI triage and replies: run on the owner's Mac by `mac-triage/` (launchd + `claude -p`,
  see `mac-triage/README.md`), which keeps its drafts locally. The Worker never calls
  Claude and has no review page; `src/ai/reply-text.ts` and `src/ai/triage.ts` are shared
  with mac-triage
- Opening preset PRs (owned by audiflow-preset-curator)
- The app's Feedback entry (owned by audiflow)

## Validation

```bash
pnpm test
pnpm run typecheck
pnpm run lint
```

Run `pnpm run types` after editing `wrangler.jsonc`; commit the regenerated
`worker-configuration.d.ts`.

## Conventions

- Pure logic (validation, locale, rendering, footer, rate-limit decision) lives outside
  `handler.ts` and is unit-tested.
- External services sit behind interfaces (`HumanVerifier`, `DiscussionPublisher`,
  `PostRepository`, `RateLimitStore`); `src/services.ts` wires the real ones and tests
  use the fakes in `test/fakes.ts`.
- D1 repositories are tested against the real migrations with `test/sqlite-d1.ts`
  (Node's built-in SQLite), not Miniflare.
- Model output (from mac-triage) is untrusted like poster text: validate every field,
  then `sanitizeReply` (`src/ai/reply-text.ts`) before anything reaches GitHub.
- `mac-triage/` is Node, not Workers: its own `tsconfig.json` (Node types, erasable
  syntax only), run directly with Node 24 type stripping, no build. Relative imports there,
  and in `src/ai/` and the files it imports, carry `.ts` extensions. `claude`, `gh` and
  notifications sit behind interfaces (`Triager`, `CommunityGitHub`, `Notifier`,
  `CommandRunner`); tests use the fakes in `mac-triage/test/fakes.ts`. Untrusted text goes
  to child processes on stdin only, never in argv or a shell.
- Pages are built only with the `html` tagged template (`src/html.ts`), which escapes
  every interpolated value.
- Text that goes to GitHub has `@` mentions defused; the email never goes there.
- Never use `>` or `>=` for numeric comparisons; write `<` or `<=`.
- Secrets come from `wrangler secret put`; `.dev.vars` is git-ignored.
- Dependencies must be at least 14 days old when added; pin exact versions.

## Key references

- docs/architecture.md: request flow, design decisions, seams for the remaining work
- README.md: setup (GitHub App, Turnstile, D1, secrets, category slugs)
