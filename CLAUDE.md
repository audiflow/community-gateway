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

- AI triage and replies, email (Resend), and the preset hand-off: later PRs plug into
  the seams in `src/follow-up/seams.ts`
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
- Pages are built only with the `html` tagged template (`src/html.ts`), which escapes
  every interpolated value.
- Text that goes to GitHub has `@` mentions defused; the email never goes there.
- Never use `>` or `>=` for numeric comparisons; write `<` or `<=`.
- Secrets come from `wrangler secret put`; `.dev.vars` is git-ignored.
- Dependencies must be at least 14 days old when added; pin exact versions.

## Key references

- docs/architecture.md: request flow, design decisions, seams for the remaining work
- README.md: setup (GitHub App, Turnstile, D1, secrets, category slugs)
