# community-gateway

Account-free posting to [audiflow community discussions](https://github.com/audiflow/community).
A Cloudflare Worker serves a form; each accepted post becomes a public GitHub Discussion
in the matching category, created by a GitHub App. The poster's optional email stays
private in D1 and is never sent to GitHub.

Status: form, validation, Turnstile, rate limiting and posting run on the dev Worker.
Reply emails and the preset hand-off are planned (audiflow/community-gateway#1).

## AI triage

The Worker does not call Claude and needs no AI key. Triage and reply drafts run
separately on the owner's Mac: [`mac-triage/`](mac-triage/README.md) is a launchd job that
calls `claude -p` (no tools, the owner's subscription) for every new discussion in
`audiflow/community`, posts high-confidence usage answers under an AI label, and keeps
everything else as a local draft that the owner posts or discards from the terminal. It
writes to GitHub through the owner's `gh` login. The reply safety rules
(`src/ai/reply-text.ts`) and the triage kinds and post-now rule (`src/ai/triage.ts`) live
in `src/ai/`, tested, and mac-triage imports them. Setup, labels, the launchd commands and
how to stop it are in [mac-triage/README.md](mac-triage/README.md).

## The form

`GET /` renders the form, `POST /` submits it. The app opens it prefilled:

```
https://<worker-url>/?lang=ja&category=bug&version=2.4.1&platform=ios
```

| Parameter | Values |
|---|---|
| `lang` | `en`, `ja` (otherwise Accept-Language, then English) |
| `category` | `question`, `bug`, `feature`, `preset` |
| `version` | app version, letters, digits, `.`, `-`, `+` (at most 32) |
| `platform` | `ios`, `android`, `other` |

Invalid values are ignored rather than shown as errors.

## Setup

```bash
pnpm install
cp .dev.vars.example .dev.vars   # fill in only what you need locally
pnpm run types                    # regenerate worker-configuration.d.ts after wrangler.jsonc changes
pnpm run dev
```

The form renders without any secret. Posting needs all of the following.

### GitHub App

Create a GitHub App for this Worker (separate from the preset curator's):

1. Repository permissions: **Discussions: Read and write** (Metadata: read is implied).
   No other permissions, no webhook.
2. Install it on `audiflow/community` only. Discussions must be enabled there.
3. Note the App ID and the installation ID (the number in the installation's settings URL).
4. Generate a private key and convert it to PKCS#8, which WebCrypto needs:
   `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app-pkcs8.pem`.

### Discussion categories

`DISCUSSION_CATEGORY_SLUGS` in `wrangler.jsonc` maps each form category to a Discussions
category slug in `COMMUNITY_REPOSITORY`. The current slugs are placeholders: create the
categories in `audiflow/community`, then copy each slug (the last path segment of
`https://github.com/audiflow/community/discussions/categories/<slug>`) into the var.
Slugs are resolved to category ids at runtime, so renaming a category's title needs no
deploy; changing a slug needs this var updated. A slug that does not exist makes posts in
that category fail with a logged `ConfigurationError` and a "try again later" page.

### Turnstile

Create a Turnstile widget (Cloudflare dashboard > Turnstile) for the Worker's hostname.
Put its site key into `TURNSTILE_SITE_KEY` in `wrangler.jsonc` (the committed value is
Cloudflare's always-pass test site key) and set the secret key as a secret. For local
development, use the
[test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/).

### D1 and secrets

The top level of `wrangler.jsonc` is the production Worker (`community-gateway`); `env.dev`
is a separate Worker, `community-gateway-dev`, with its own D1 database, served at
https://community-gateway-dev.reedom.workers.dev. Set up the dev Worker first:

```bash
pnpm exec wrangler d1 create community-gateway-dev  # put the id into env.dev in wrangler.jsonc
pnpm exec wrangler d1 migrations apply community-gateway-dev --remote --env dev
pnpm exec wrangler secret put TURNSTILE_SECRET_KEY --env dev
pnpm exec wrangler secret put IP_HASH_SALT --env dev
pnpm exec wrangler secret put GITHUB_APP_ID --env dev
pnpm exec wrangler secret put GITHUB_APP_INSTALLATION_ID --env dev
pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY --env dev
pnpm exec wrangler deploy --env dev
```

Secrets are per Worker, so production needs its own set:

```bash
pnpm exec wrangler d1 create community-gateway      # put the id into wrangler.jsonc
pnpm exec wrangler d1 migrations apply community-gateway --remote
pnpm exec wrangler secret put TURNSTILE_SECRET_KEY
pnpm exec wrangler secret put IP_HASH_SALT            # any long random string, e.g. openssl rand -hex 32
pnpm exec wrangler secret put GITHUB_APP_ID
pnpm exec wrangler secret put GITHUB_APP_INSTALLATION_ID
pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY  # contents of app-pkcs8.pem
pnpm run deploy
```

Changing `IP_HASH_SALT` resets every rate-limit counter, which is harmless.

## Commands

| Command | Purpose |
|---|---|
| `pnpm test` | Unit and handler tests, mac-triage included (vitest, fakes only) |
| `pnpm run typecheck` | Worker, test and mac-triage type checks |
| `pnpm run lint` | Biome lint and format check |
| `pnpm run format` | Biome format |
| `pnpm run dev` | Local Worker via `wrangler dev` |
| `pnpm run types` | Regenerate `worker-configuration.d.ts` |
| `pnpm run deploy` | Deploy with wrangler |

See [docs/architecture.md](docs/architecture.md) for the request flow and design.
