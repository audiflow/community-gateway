import { describe, expect, it } from "vitest";
import { communityRepository } from "../src/config.ts";
import { GhCliGitHub } from "../src/github.ts";
import { FakeRunner, ok } from "./fakes.ts";

function body(call: { options: { input?: string | undefined } }): {
  query: string;
  variables: Record<string, unknown>;
} {
  return JSON.parse(call.options.input ?? "");
}

const discussionNode = {
  id: "D_1",
  number: 1,
  title: "t",
  body: "b",
  url: "https://github.com/audiflow/community/discussions/1",
  createdAt: "2026-12-01T00:00:00Z",
  closed: false,
  locked: false,
  isAnswered: null,
  authorAssociation: "NONE",
  author: { login: "community-gateway[bot]" },
  category: { slug: "q-a" },
  labels: { nodes: [{ name: "kind:other" }] },
  comments: { nodes: [{ authorAssociation: "OWNER", author: null }] },
};

describe("GhCliGitHub", () => {
  it("sends every request as JSON on stdin, never as arguments", async () => {
    const runner = new FakeRunner(() =>
      ok(JSON.stringify({ data: { addDiscussionComment: { comment: { url: "https://x" } } } })),
    );
    const github = new GhCliGitHub(runner, communityRepository);
    await github.addComment("D_1", "body with $(rm -rf ~) and 'quotes'");
    const [call] = runner.calls;
    expect(call?.command).toBe("gh");
    expect(call?.args).toEqual(["api", "graphql", "--input", "-"]);
    expect(body(call ?? { options: {} }).variables).toEqual({
      discussionId: "D_1",
      body: "body with $(rm -rf ~) and 'quotes'",
    });
  });

  it("lists discussions across pages and reads their flags", async () => {
    let page = 0;
    const runner = new FakeRunner(() => {
      page += 1;
      return ok(
        JSON.stringify({
          data: {
            repository: {
              discussions: {
                pageInfo: { hasNextPage: page === 1, endCursor: `c${page}` },
                nodes: [{ ...discussionNode, number: page }],
              },
            },
          },
        }),
      );
    });
    const list = await new GhCliGitHub(runner, communityRepository).listDiscussions();
    expect(list.map((d) => d.number)).toEqual([1, 2]);
    expect(list[0]).toMatchObject({
      isAnswered: false,
      labels: ["kind:other"],
      comments: [{ authorLogin: null, authorAssociation: "OWNER" }],
    });
    expect(body(runner.calls[1] ?? { options: {} }).variables.after).toBe("c1");
  });

  it("gets one discussion by number and fails when it does not exist", async () => {
    let node: unknown = discussionNode;
    const runner = new FakeRunner(() =>
      ok(JSON.stringify({ data: { repository: { discussion: node } } })),
    );
    const github = new GhCliGitHub(runner, communityRepository);
    expect(await github.getDiscussion(1)).toMatchObject({ number: 1, labels: ["kind:other"] });
    expect(body(runner.calls[0] ?? { options: {} }).variables.number).toBe(1);
    node = null;
    await expect(github.getDiscussion(99)).rejects.toThrow("#99 not found");
  });

  it("refuses labels that do not exist instead of creating them", async () => {
    const runner = new FakeRunner(() =>
      ok(
        JSON.stringify({
          data: { repository: { labels: { nodes: [{ id: "L1", name: "ai-triaged" }] } } },
        }),
      ),
    );
    const github = new GhCliGitHub(runner, communityRepository);
    await expect(github.addLabels("D_1", ["ai-triaged", "kind:other"])).rejects.toThrow(
      "Labels missing in the repository: kind:other",
    );
    expect(runner.calls).toHaveLength(1);
  });

  it("reports GraphQL errors even when gh exits non-zero", async () => {
    const runner = new FakeRunner(() => ({
      exitCode: 1,
      stdout: JSON.stringify({ errors: [{ message: "Resource not accessible" }] }),
      stderr: "gh: error",
    }));
    const github = new GhCliGitHub(runner, communityRepository);
    await expect(github.listDiscussions()).rejects.toThrow(
      "List discussions: Resource not accessible",
    );
  });

  it("puts the search inside the community repository", async () => {
    const runner = new FakeRunner(() => ok(JSON.stringify({ data: { search: { nodes: [] } } })));
    await new GhCliGitHub(runner, communityRepository).searchDiscussions(["sleep", "timer"], 6);
    expect(body(runner.calls[0] ?? { options: {} }).variables.q).toBe(
      "repo:audiflow/community sleep OR timer",
    );
  });
});
