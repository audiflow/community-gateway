import { html, type SafeHtml } from "../html";
import type { PendingDraft } from "../storage/draft-repository";

export interface AdminPageInput {
  email: string;
  csrfToken: string;
  drafts: readonly PendingDraft[];
}

/** The owner's review page; English only, since only the owner sees it. */
export function renderAdminPage(input: AdminPageInput): string {
  const items =
    input.drafts.length === 0
      ? html`<p>No drafts are waiting.</p>`
      : input.drafts.map((draft) => renderDraft(draft, input.csrfToken));
  return layout(
    "Pending replies",
    html`
    <p class="meta">Signed in as ${input.email} through Cloudflare Access.</p>
    ${items}`,
  );
}

export function renderAdminMessage(title: string, message: string): string {
  return layout(title, html`<p>${message}</p><p><a href="/admin">Back to the drafts</a></p>`);
}

function renderDraft(draft: PendingDraft, csrfToken: string): SafeHtml {
  const base = `/admin/drafts/${encodeURIComponent(draft.id)}`;
  return html`<section>
  <h2>${discussionLink(draft.discussionUrl, draft.postTitle)}</h2>
  <p class="meta">${draft.kind}, ${draft.confidence} confidence, ${draft.language}, ${draft.createdAt}${
    draft.duplicateOf === null ? undefined : html`, may duplicate #${draft.duplicateOf}`
  }</p>
  <form method="post" action="${base}/approve">
    <input type="hidden" name="csrf" value="${csrfToken}">
    <label for="body-${draft.id}">Reply (Markdown; posted with the "Reviewed by the audiflow team" footer)</label>
    <textarea id="body-${draft.id}" name="body" rows="12">${draft.body}</textarea>
    <button type="submit">Approve and post</button>
  </form>
  <form method="post" action="${base}/discard">
    <input type="hidden" name="csrf" value="${csrfToken}">
    <button type="submit" class="secondary">Discard</button>
  </form>
</section>`;
}

/** Only GitHub links become hrefs; the URL comes from D1, but a bad row must not inject one. */
function discussionLink(url: string, title: string): SafeHtml {
  if (!url.startsWith("https://github.com/")) return html`${title}`;
  return html`<a href="${url}">${title}</a>`;
}

function layout(title: string, content: SafeHtml): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
section { border-top: 1px solid #ccc; padding: 1rem 0; }
h2 { font-size: 1.1rem; margin: 0 0 0.3rem; }
label { display: block; font-weight: 600; }
textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 0.4rem; }
button { font: inherit; padding: 0.4rem 1.2rem; margin-top: 0.5rem; }
.secondary { background: none; border: 1px solid #888; }
.meta { color: #555; }
</style>
</head>
<body>
<h1>${title}</h1>
${content}
</body>
</html>
`.value;
}
