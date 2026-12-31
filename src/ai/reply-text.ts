/**
 * Not imported by the Worker: AI triage runs on the owner's Mac (`mac-triage/`), which
 * reuses these rules for every comment it posts through GitHub. They stay here, tested,
 * because they are the safety boundary between model output and a public discussion.
 * Imports carry `.ts` extensions because mac-triage runs this file directly with Node's
 * type stripping, which does not guess extensions.
 */
import type { Locale } from "../domain.ts";
import { defuseMentions } from "../posting/discussion-body.ts";

/** Longest reply accepted from the model, in code points; longer means it went off-task. */
export const maxReplyLength = 4000;
/** Longest owner-edited reply accepted for posting, in code points. */
export const maxReviewedReplyLength = 20_000;

/**
 * Provisional wording (audiflow/community-gateway#1), shown as a quote at the top of every
 * comment Claude posts without review so nobody mistakes it for the team's answer.
 */
export const aiAnswerLabels: Readonly<Record<Locale, string>> = {
  en: "> This answer was written by AI (Claude) and may be wrong. The audiflow team will follow up if needed.",
  ja: "> この回答は AI（Claude）が書いたもので、誤りを含むことがあります。必要に応じて audiflow のチームが補足します。",
};

/**
 * Provisional wording (audiflow/community-gateway#1). An approved draft carries no AI
 * label: the owner read it and takes responsibility, so only this footer marks it.
 */
export const reviewedFooters: Readonly<Record<Locale, string>> = {
  en: "_Reviewed by the audiflow team._",
  ja: "_audiflow のチームが確認しました。_",
};

const duplicateIntros: Readonly<Record<Locale, string>> = {
  en: "This may already be discussed here:",
  ja: "同じ内容の投稿があるかもしれません:",
};

/** Hosts and path prefixes a model-written link may point to; everything else is unlinked. */
const allowedLinkPrefixes: readonly { host: string; path: string }[] = [
  { host: "github.com", path: "/audiflow/" },
  { host: "raw.githubusercontent.com", path: "/audiflow/" },
];

export function isAllowedLink(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  return allowedLinkPrefixes.some(
    (prefix) => url.hostname === prefix.host && url.pathname.startsWith(prefix.path),
  );
}

// Markdown links and images, then bare URLs (GitHub autolinks "www." too). One pass keeps a
// kept Markdown link from being looked at again as a bare URL.
const linkPattern = /(!?)\[([^\]\n]*)\]\(([^)\s]*)[^)\n]*\)|(?:https?:\/\/|www\.)[^\s<>()[\]]+/gi;
const trailingPunctuation = /[.,;:!?'"]+$/;
// Raw HTML (including <https://...> autolinks) could add links or markup GitHub keeps.
const htmlStart = /<(?=[a-z/!?])/gi;

/**
 * Makes model-written Markdown safe to post through the App: links only to audiflow's own
 * repositories (a prompt-injected post must not turn the App into a link spammer), no
 * images (tracking pixels), no raw HTML, and no @-mentions.
 */
export function sanitizeReply(markdown: string): string {
  const unlinked = markdown.replace(
    linkPattern,
    (
      match: string,
      bang: string | undefined,
      text: string | undefined,
      target: string | undefined,
    ) => {
      if (target !== undefined) {
        if (bang === "!") return text ?? "";
        return isAllowedLink(target) ? match : (text ?? "");
      }
      const trailing = trailingPunctuation.exec(match)?.[0] ?? "";
      const url = match.slice(0, match.length - trailing.length);
      return (isAllowedLink(url) ? url : "(link removed)") + trailing;
    },
  );
  return defuseMentions(unlinked.replace(htmlStart, "&lt;")).trim();
}

export function codePointLength(text: string): number {
  return [...text].length;
}

/** Appends a pointer to an earlier discussion; the URL comes from GitHub, not the model. */
export function withDuplicateLink(
  reply: string,
  locale: Locale,
  duplicateUrl: string | undefined,
): string {
  if (duplicateUrl === undefined) return reply;
  return `${reply}\n\n${duplicateIntros[locale]} ${duplicateUrl}`;
}

/** The comment Claude posts on its own: the AI label first, then the reply. */
export function aiAnswerComment(reply: string, locale: Locale): string {
  return `${aiAnswerLabels[locale]}\n\n${reply}\n`;
}

/** The comment for an approved draft. The owner's text keeps its links; mentions are defused. */
export function reviewedComment(reply: string, locale: Locale): string {
  return `${defuseMentions(reply.trim())}\n\n---\n\n${reviewedFooters[locale]}\n`;
}
