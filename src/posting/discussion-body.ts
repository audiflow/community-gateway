// The `.ts` extension lets mac-triage load this file with Node's type stripping.
import type { Platform, ValidPost } from "../domain.ts";

const platformLabels: Readonly<Record<Platform, string>> = {
  ios: "iOS",
  android: "Android",
  other: "other",
};

/**
 * Markdown body of the discussion: the poster's text, then a footer naming the form.
 * The email never appears here; it stays in D1 only.
 */
export function discussionBody(post: ValidPost): string {
  const details: string[] = [];
  if (post.name) details.push(`by ${escapeInline(post.name)}`);
  if (post.appVersion) details.push(`app ${escapeInline(post.appVersion)}`);
  if (post.platform) details.push(platformLabels[post.platform]);
  const suffix = 0 < details.length ? ` (${details.join(", ")})` : "";
  return `${defuseMentions(post.body)}\n\n---\n\n_Posted through the audiflow community form${suffix}._\n`;
}

export function discussionTitle(post: ValidPost): string {
  return defuseMentions(post.title);
}

// A zero-width space after "@" keeps GitHub from notifying whoever the text names, so
// the form cannot be used to ping arbitrary GitHub users through the App.
const zeroWidthSpace = String.fromCodePoint(0x200b);

export function defuseMentions(text: string): string {
  return text.replace(/@/g, `@${zeroWidthSpace}`);
}

/** The footer is one italic line, so markup in a name must not end it or add links. */
function escapeInline(text: string): string {
  return defuseMentions(text.replace(/[\\`*_{}[\]()<>#+!|~]/g, (char) => `\\${char}`));
}
