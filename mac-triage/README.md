# mac-triage

AI triage for [audiflow community discussions](https://github.com/audiflow/community), run
by launchd on the owner's Mac with `claude -p` on the owner's Claude subscription. The
Worker in this repository never calls Claude.

Every five minutes the job:

1. Lists the newest discussions in `audiflow/community` (form posts and posts made
   directly on GitHub alike) and keeps those that still need triage (see
   [Which discussions are triaged](#which-discussions-are-triaged)).
2. Loads the grounding documents (the audiflow FR docs and the preset docs, from
   raw.githubusercontent.com, cached on disk for an hour) and searches the forum for
   possible duplicates.
3. Calls `claude -p` twice per discussion (see
   [How documents are chosen](#how-documents-are-chosen)), at most 10 calls (5
   discussions) per run.
4. Validates the answer and decides with `decideReply` (`src/ai/triage.ts`):
   - **Usage question, high confidence**: posts the answer as a comment, prefixed with the
     AI label (`aiAnswerComment`), then adds `ai-triaged`, the kind label and
     `ai-answered`.
   - **Everything else**: writes a draft to
     `~/Library/Application Support/audiflow-community-triage/drafts/<number>.json`, adds
     `ai-triaged` and the kind label (so it is not picked again), and shows a macOS
     notification naming only the discussion number.

Requirements: Node 24 (runs the `.ts` files directly with type stripping, no build),
`claude` logged in with the subscription, `gh` logged in as the owner with access to
`audiflow/community`. No dependencies beyond this repository's dev tools for tests.

## Setup

Run these yourself, from the main checkout of this repository (the plist records this
checkout's path):

```bash
# 1. Labels the script writes (it never creates labels itself)
gh label create ai-triaged -R audiflow/community --color BFD4F2 --description "Seen by the AI triage"
gh label create ai-answered -R audiflow/community --color F9D0C4 --description "Answered by AI (Claude) without review"
gh label create kind:usage-question -R audiflow/community --color C5DEF5 --description "AI triage: usage question"
gh label create kind:bug-report -R audiflow/community --color D93F0B --description "AI triage: bug report"
gh label create kind:feature-request -R audiflow/community --color A2EEEF --description "AI triage: feature request"
gh label create kind:preset-request -R audiflow/community --color 0E8A16 --description "AI triage: preset request"
gh label create kind:other -R audiflow/community --color EDEDED --description "AI triage: other"

# 2. Check the logins the job uses
gh auth status
claude auth status

# 3. Try one run without writing anything (calls Claude, prints the decisions)
node mac-triage/src/cli.ts run --dry-run --max-calls 2

# 4. Install the launchd job
mkdir -p ~/Library/Logs/audiflow-community-triage
node mac-triage/src/launchd.ts > ~/Library/LaunchAgents/com.audiflow.community-triage.plist
plutil -lint ~/Library/LaunchAgents/com.audiflow.community-triage.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.audiflow.community-triage.plist
```

`launchd.ts` fills the template in `launchd/com.audiflow.community-triage.plist.template`:
the real path of the current `node` (not a version manager's per-shell symlink), this
checkout's `mac-triage/src/cli.ts`, a `PATH` with the directories of `node`, `claude` and
`gh`, and the log directory. Pass `--node`, `--claude` or `--gh` with a path to override
what it finds. Rerun step 4 (after `bootout`, below) when Node is upgraded or the checkout
moves.

Logs: `~/Library/Logs/audiflow-community-triage/triage.log` (one JSON line per event,
discussion numbers only, never post or model text) and `triage.err.log`.

## Stopping it

```bash
launchctl bootout gui/$(id -u)/com.audiflow.community-triage   # stop and unload
rm ~/Library/LaunchAgents/com.audiflow.community-triage.plist   # do not load at next login
launchctl kickstart gui/$(id -u)/com.audiflow.community-triage  # run once now (while loaded)
```

## Commands

```
node mac-triage/src/cli.ts run [--max-calls <n>] [--dry-run]
node mac-triage/src/cli.ts triage <number> --dry-run
node mac-triage/src/cli.ts triage --stdin --dry-run
node mac-triage/src/cli.ts drafts list [--pending]
node mac-triage/src/cli.ts drafts post <number> [--stdin]
node mac-triage/src/cli.ts drafts discard <number>
node mac-triage/src/cli.ts failures list
node mac-triage/src/cli.ts failures clear <number>
```

All take `--data-dir <dir>` (default `~/Library/Application Support/audiflow-community-triage`).

- `run --max-calls <n>` counts `claude -p` calls, two per discussion, so `n` must be at
  least 2.
- `triage <n> --dry-run` triages one discussion whatever its labels or skip rules, and
  `triage --stdin --dry-run` does the same for a post read from stdin as
  `{"title": "...", "body": "..."}`. Both make the same two Claude calls as a run and
  print the selected document ids, kind, confidence, language, the decision (`post_now`
  or `draft`) and the reply; they write nothing to GitHub, drafts or failure records and
  take no lock. `--dry-run` is required. Use it to check a prompt or document change:
  `echo '{"title":"Sleep timer","body":"How do I stop at the end of the episode?"}' | node mac-triage/src/cli.ts triage --stdin --dry-run`.
- `drafts list` prints the drafts as JSON and changes nothing.
- `drafts post <n>` posts the draft as a comment with the "Reviewed by the audiflow team"
  footer (`reviewedComment`, no AI label) and marks the draft posted. With `--stdin`, the
  text read from stdin replaces the draft, e.g.
  `pbpaste | node mac-triage/src/cli.ts drafts post 12 --stdin`.
- `drafts discard <n>` marks the draft discarded; nothing is written to GitHub.
- `failures list` / `failures clear <n>` show and reset the retry records.

`drafts post` and `drafts discard` are for the owner to type in their own terminal after
reading the draft. They are not run by launchd, and an agent should not run them for the
owner: posting is the owner's review decision.

## Which discussions are triaged

A discussion is skipped, without any label, when it:

- already has `ai-triaged`;
- is closed or locked, or has an accepted answer;
- was started by the team (author association `OWNER`, `MEMBER` or `COLLABORATOR`), such
  as announcements;
- already has a comment from the team. This also keeps a second AI answer from being
  posted when the comment went through but adding the labels failed, because the script
  comments as the owner;
- failed recently (waiting for the retry gap) or failed too often (below).

Form posts are created by the Worker's GitHub App, whose association is `NONE`, so they
are triaged like posts made on GitHub. Up to 200 of the newest discussions are looked at
per run; the newest are triaged first.

## How documents are chosen

The documentation is in English, while posts can be in any language, so documents are
chosen by Claude rather than by matching words (which found nothing in common between a
Japanese post and the English docs, and sent the wrong ones).

1. **Selection call.** A small `claude -p` call, with the same flags, environment, empty
   directory and stdin as the answer call and its own short system prompt, gets a table
   of contents and the post. The table lists every document's id (such as
   `audiflow/docs/fr/09-sleep-timer`), title, opening summary and `##`/`###` headings,
   without frontmatter. Its JSON schema allows only an enum of the known ids, at most 4
   (`maxSelectedDocuments`), and the reply is checked again (`parseSelection`). If the
   call fails or names nothing, the run logs it and falls back to
   `01-app-foundation` and the preset overview (`fallbackDocumentIds`); it is not a
   failure of the discussion.
2. **Answer call.** Gets the full text of the selected documents, most relevant first, up
   to 40,000 characters each (`perDocumentMaxChars`; the largest FR doc is ~29k) and
   80,000 in total (`groundingBudgetChars`, ~20-25k tokens), plus the table of contents of
   all documents so Claude knows what exists.

The log line `documents_selected` records the ids sent and whether the fallback was used.

## Limits and failures

- **Calls per run**: at most 10 `claude -p` calls (`defaultMaxClaudeCallsPerRun`). Each
  discussion takes two (`claudeCallsPerPost`: the small selection call and the answer
  call), so a run triages at most 5 discussions, and a burst of posts or a spam wave uses
  at most 120 calls an hour of the subscription, 60 of them answer calls. A discussion is
  started only when both its calls fit; the rest wait for the next run. `--max-calls`
  overrides the cap for a manual run.
- **Lock**: `run.lock` in the data directory keeps two runs (launchd and a manual one)
  from triaging the same discussion twice. A lock whose process is gone, or older than 30
  minutes, is taken over.
- **Failures**: a failure on one discussion (Claude error or timeout, invalid output,
  GitHub error) is recorded and the run goes on. The discussion gets no label, so it is
  retried after 10, then 20 minutes. After 3 failed attempts it is left alone and one
  notification is shown; `failures clear <n>` makes it eligible again.
- **Run-level failures** (listing discussions, loading every grounding document) end the
  run before any Claude call and count against no discussion.

## How untrusted text is handled

Discussion titles and bodies, earlier discussions and the model's output are all
untrusted.

- **Claude has nothing to run.** `claude -p` gets `--tools ""` (no built-in tools),
  `--strict-mcp-config` without an MCP config (no MCP servers), `--setting-sources project`
  from a new empty temporary directory (no user settings, hooks or plugins, and no project
  to find), `--safe-mode` (no CLAUDE.md, skills, plugins, hooks or agents),
  `--disable-slash-commands`, and `--no-session-persistence` (no transcript kept). A
  prompt-injected post can at worst change the JSON it returns.
- **The prompt goes on stdin**, never into argv or a shell. Post text is wrapped in tags
  the system prompt declares as data, and `neutralize` stops it from closing or opening
  those tags.
- **The environment is reduced** to `HOME`, `USER`, `LOGNAME`, `PATH`, `TMPDIR`, `LANG`
  and `SHELL`, so `ANTHROPIC_API_KEY` (which would switch to API billing) and GitHub
  tokens never reach `claude`.
- **Output is validated again** after the JSON schema: kind, confidence, language, the
  reply and `duplicate_of` are checked; malformed or oversized output is rejected, not
  repaired. `sanitizeReply` (`src/ai/reply-text.ts`) keeps links only to audiflow
  repositories, drops images and raw HTML, defuses `@` mentions and caps the length. A
  duplicate link is used only if the number was among the search results, and its URL
  comes from GitHub, not the model.
- **GitHub calls** go through `gh api graphql --input -` with the query and variables as
  JSON on stdin. Duplicate search terms are letters and digits only, so a post cannot add
  search qualifiers.
- **Notifications** use a constant AppleScript that reads its text from `argv`, and the
  text is a fixed sentence with the discussion number only.
- **Drafts** are written with owner-only permissions and checked field by field when read,
  since they may be edited by hand.

## Why the owner's `gh` login, not the GitHub App

The script writes to GitHub through `gh` as the owner instead of the Worker's GitHub App:

- **No new copy of the App's private key.** The App key lets anyone create discussions
  as the form; keeping it only in the Worker's secrets avoids a second copy on a laptop
  (even in the Keychain, it would be readable by anything running as the owner).
- **Labels and comments just work.** The owner administers `audiflow/community` and can
  add labels there; the App was set up with Discussions write only, for the form, and
  would have to be checked (and possibly widened) for labelling.
- **Reviewed replies are the owner's.** A draft posted with "Reviewed by the audiflow
  team" comes from the person who reviewed it.
- **Simpler**: no JWT signing or installation tokens in the script, and the owner's
  existing `gh` login is reused.

The cost: AI answers posted without review also appear under the owner's account. The AI
label at the top of each such comment (`aiAnswerLabels`) and the `ai-answered` label say
that Claude wrote it. `CommunityGitHub` (`src/github.ts`) is the only GitHub seam, so a
switch to the App later is one new implementation of that interface.

## Development

Tests are in `mac-triage/test` and use fakes for `claude`, `gh`, notifications and the
documents; they run with the repository's `pnpm test`, `pnpm run typecheck` (separate
`mac-triage/tsconfig.json` with Node types) and `pnpm run lint`. Imports use `.ts`
extensions, including the shared `src/ai/` modules, because Node's type stripping does not
resolve extensionless imports.
