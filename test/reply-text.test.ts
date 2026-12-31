import { describe, expect, it } from "vitest";
import {
  aiAnswerComment,
  aiAnswerLabels,
  isAllowedLink,
  reviewedComment,
  sanitizeReply,
  withDuplicateLink,
} from "../src/ai/reply-text";

describe("sanitizeReply", () => {
  it("keeps links to audiflow repositories", () => {
    const text =
      "See [the docs](https://github.com/audiflow/audiflow/blob/main/docs/fr/09-sleep-timer.md).";
    expect(sanitizeReply(text)).toBe(text);
  });

  it("keeps the text of other Markdown links and drops the target", () => {
    expect(sanitizeReply("Read [this guide](https://evil.example/guide).")).toBe(
      "Read this guide.",
    );
    expect(sanitizeReply("[x](https://github.com/someone-else/repo)")).toBe("x");
  });

  it("removes bare foreign URLs but keeps trailing punctuation", () => {
    expect(sanitizeReply("Go to https://evil.example/a, then www.evil.example.")).toBe(
      "Go to (link removed), then (link removed).",
    );
    expect(sanitizeReply("Docs: https://github.com/audiflow/audiflow-preset.")).toBe(
      "Docs: https://github.com/audiflow/audiflow-preset.",
    );
  });

  it("drops images, even from allowed hosts", () => {
    expect(sanitizeReply("![pixel](https://github.com/audiflow/x.png) done")).toBe("pixel done");
  });

  it("neutralises raw HTML and autolinks", () => {
    expect(sanitizeReply('<a href="https://evil.example">x</a> <https://evil.example>')).toBe(
      '&lt;a href="(link removed)">x&lt;/a> <(link removed)>',
    );
    expect(sanitizeReply("1 < 2")).toBe("1 < 2");
  });

  it("defuses mentions", () => {
    expect(sanitizeReply("cc @audiflow/team")).toBe("cc @\u200baudiflow/team");
  });
});

describe("isAllowedLink", () => {
  it.each([
    ["https://github.com/audiflow/community/discussions/3", true],
    ["https://raw.githubusercontent.com/audiflow/audiflow/main/docs/fr/index.md", true],
    ["http://github.com/audiflow/audiflow", false],
    ["https://github.com/audiflowfake/x", false],
    ["https://github.com.evil.example/audiflow/x", false],
    ["https://user@github.com/audiflow/x", false],
    ["javascript:alert(1)", false],
  ])("%s -> %s", (url, allowed) => {
    expect(isAllowedLink(url)).toBe(allowed);
  });
});

describe("comment bodies", () => {
  it("labels AI answers in the poster's language", () => {
    expect(aiAnswerComment("Answer", "en")).toBe(`${aiAnswerLabels.en}\n\nAnswer\n`);
    expect(aiAnswerComment("回答", "ja").startsWith("> この回答は AI（Claude）が書いたもの")).toBe(
      true,
    );
  });

  it("adds the reviewed footer and no AI label to approved drafts", () => {
    const en = reviewedComment("  Thanks @someone  ", "en");
    expect(en).toBe("Thanks @\u200bsomeone\n\n---\n\n_Reviewed by the audiflow team._\n");
    expect(en).not.toContain("AI");
    expect(reviewedComment("ありがとう", "ja")).toContain("_audiflow のチームが確認しました。_");
  });

  it("appends the duplicate link only when there is one", () => {
    expect(withDuplicateLink("A", "en", undefined)).toBe("A");
    expect(
      withDuplicateLink("A", "ja", "https://github.com/audiflow/community/discussions/4"),
    ).toBe(
      "A\n\n同じ内容の投稿があるかもしれません: https://github.com/audiflow/community/discussions/4",
    );
  });
});
