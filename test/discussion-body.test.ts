import { describe, expect, it } from "vitest";
import { discussionBody, discussionTitle } from "../src/posting/discussion-body";

const zwsp = String.fromCodePoint(0x200b);

describe("discussionBody", () => {
  it("ends with a footer naming the form", () => {
    expect(discussionBody({ category: "question", title: "t", body: "How do I add a feed?" })).toBe(
      "How do I add a feed?\n\n---\n\n_Posted through the audiflow community form._\n",
    );
  });

  it("adds name, version and platform when given, never the email", () => {
    const body = discussionBody({
      category: "bug",
      title: "t",
      body: "It crashes.",
      name: "Taro",
      email: "taro@example.com",
      appVersion: "2.4.1",
      platform: "ios",
    });
    expect(body).toContain(
      "_Posted through the audiflow community form (by Taro, app 2.4.1, iOS)._",
    );
    expect(body).not.toContain("example.com");
  });

  it("escapes markup in the name so it cannot break the footer or add links", () => {
    const body = discussionBody({
      category: "bug",
      title: "t",
      body: "x",
      name: "_[click](https://evil)_",
    });
    expect(body).toContain("by \\_\\[click\\]\\(https://evil\\)\\_");
  });

  it("defuses mentions in the body, title and name", () => {
    const post = {
      category: "bug" as const,
      title: "@reedom look",
      body: "cc @octocat",
      name: "@x",
    };
    expect(discussionBody(post)).toContain(`cc @${zwsp}octocat`);
    expect(discussionBody(post)).toContain(`by @${zwsp}x`);
    expect(discussionTitle(post)).toBe(`@${zwsp}reedom look`);
  });
});
