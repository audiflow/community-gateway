import { describe, expect, it } from "vitest";
import { GitHubDiscussionSearch, searchTerms } from "../src/ai/duplicates";
import type { PublishedPost } from "../src/follow-up/seams";
import { GitHubGraphqlClient } from "../src/posting/github-graphql";

const post: PublishedPost = {
  postId: "post-1",
  discussion: { id: "D_new", url: "https://github.com/audiflow/community/discussions/9" },
  category: "question",
  title: "Sleep timer stops early",
  body: "It stops after five minutes.",
  locale: "en",
  hasEmail: false,
};

describe("searchTerms", () => {
  it("keeps only words, so a post cannot add search qualifiers", () => {
    expect(searchTerms("repo:someone/else is:open Sleep timer", "")).toEqual([
      "repo",
      "someone",
      "else",
      "open",
      "sleep",
      "timer",
    ]);
  });

  it("falls back to the body when the title is short", () => {
    expect(searchTerms("Help", "The sleep timer never stops")).toEqual([
      "help",
      "sleep",
      "timer",
      "never",
      "stops",
    ]);
  });

  it("keeps Japanese runs as terms", () => {
    expect(searchTerms("スリープタイマーが止まらない", "")).toEqual([
      "スリープタイマーが止まらない",
    ]);
  });
});

describe("GitHubDiscussionSearch", () => {
  it("searches the community repository and drops the new discussion itself", async () => {
    let request: { query: string; variables: { q: string; first: number } } | undefined;
    const fetchFn = async (_url: string, init: RequestInit) => {
      request = JSON.parse(String(init.body));
      return Response.json({
        data: {
          search: {
            nodes: [
              {
                id: "D_new",
                number: 9,
                title: "Sleep timer stops early",
                url: post.discussion.url,
                bodyText: "",
              },
              {
                id: "D_4",
                number: 4,
                title: "Sleep timer",
                url: "https://github.com/audiflow/community/discussions/4",
                bodyText: "x".repeat(900),
              },
              {},
            ],
          },
        },
      });
    };
    const client = new GitHubGraphqlClient({ token: async () => "ghs_fake" }, fetchFn);
    const search = new GitHubDiscussionSearch(client, { owner: "audiflow", name: "community" });

    const found = await search.candidates(post);

    expect(request?.variables.q).toBe("repo:audiflow/community sleep OR timer OR stops OR early");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ number: 4, title: "Sleep timer" });
    expect(found[0]?.excerpt).toHaveLength(600);
  });

  it("does not search without terms", async () => {
    const client = new GitHubGraphqlClient({ token: async () => "t" }, async () => {
      throw new Error("unexpected call");
    });
    const search = new GitHubDiscussionSearch(client, { owner: "audiflow", name: "community" });
    expect(await search.candidates({ ...post, title: "?", body: "!" })).toEqual([]);
  });
});
