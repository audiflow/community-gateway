import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../src/env";
import { GitHubDiscussionPublisher } from "../src/posting/github-discussion-publisher";

const slugs = { question: "q-a", bug: "bug-reports", feature: "ideas", preset: "preset-requests" };
const repository = { owner: "audiflow", name: "community" };
const tokens = { token: async () => "ghs_fake" };

interface GraphqlCall {
  query: string;
  variables: Record<string, unknown>;
  authorization: string | null;
}

function fakeGitHub(responses: Response[]) {
  const calls: GraphqlCall[] = [];
  const fetchFn = async (url: string, init: RequestInit): Promise<Response> => {
    expect(url).toBe("https://api.github.com/graphql");
    const body = JSON.parse(String(init.body)) as Omit<GraphqlCall, "authorization">;
    calls.push({ ...body, authorization: new Headers(init.headers).get("Authorization") });
    const response = responses.shift();
    if (!response) throw new Error("unexpected GitHub call");
    return response;
  };
  return { calls, fetchFn };
}

const categoriesResponse = () =>
  Response.json({
    data: {
      repository: {
        id: "R_community",
        discussionCategories: {
          nodes: [
            { id: "DIC_q", slug: "q-a" },
            { id: "DIC_bug", slug: "bug-reports" },
          ],
        },
      },
    },
  });

const createdResponse = (n: number) =>
  Response.json({
    data: {
      createDiscussion: {
        discussion: { id: `D_${n}`, url: `https://github.com/audiflow/community/discussions/${n}` },
      },
    },
  });

describe("GitHubDiscussionPublisher", () => {
  it("resolves the category by slug and creates the discussion", async () => {
    const github = fakeGitHub([categoriesResponse(), createdResponse(7)]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);

    const created = await publisher.createDiscussion({ category: "bug", title: "T", body: "B" });

    expect(created).toEqual({
      id: "D_7",
      url: "https://github.com/audiflow/community/discussions/7",
    });
    expect(github.calls[0]?.variables).toEqual({ owner: "audiflow", name: "community" });
    expect(github.calls[1]?.query).toContain("createDiscussion");
    expect(github.calls[1]?.variables).toEqual({
      input: { repositoryId: "R_community", categoryId: "DIC_bug", title: "T", body: "B" },
    });
    expect(github.calls[1]?.authorization).toBe("Bearer ghs_fake");
  });

  it("looks the categories up once per publisher", async () => {
    const github = fakeGitHub([categoriesResponse(), createdResponse(1), createdResponse(2)]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    await publisher.createDiscussion({ category: "bug", title: "a", body: "b" });
    await publisher.createDiscussion({ category: "question", title: "a", body: "b" });
    expect(github.calls).toHaveLength(3);
  });

  it("names a configured slug that the repository does not have", async () => {
    const github = fakeGitHub([categoriesResponse()]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    const attempt = publisher.createDiscussion({ category: "preset", title: "a", body: "b" });
    await expect(attempt).rejects.toBeInstanceOf(ConfigurationError);
    await expect(attempt).rejects.toThrow(/preset-requests/);
  });

  it("surfaces GraphQL errors returned with HTTP 200", async () => {
    const github = fakeGitHub([
      categoriesResponse(),
      Response.json({ errors: [{ message: "Resource not accessible by integration" }] }),
    ]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    await expect(
      publisher.createDiscussion({ category: "bug", title: "a", body: "b" }),
    ).rejects.toThrow(/Resource not accessible/);
  });

  it("retries the category lookup after a failed one", async () => {
    const github = fakeGitHub([
      new Response("bad gateway", { status: 502 }),
      categoriesResponse(),
      createdResponse(3),
    ]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    await expect(
      publisher.createDiscussion({ category: "bug", title: "a", body: "b" }),
    ).rejects.toMatchObject({ status: 502 });
    await expect(
      publisher.createDiscussion({ category: "bug", title: "a", body: "b" }),
    ).resolves.toMatchObject({ id: "D_3" });
  });

  it("reports a repository the installation cannot see", async () => {
    const github = fakeGitHub([Response.json({ data: { repository: null } })]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    await expect(
      publisher.createDiscussion({ category: "bug", title: "a", body: "b" }),
    ).rejects.toThrow(/not visible/);
  });

  it("adds a comment to a discussion by node id", async () => {
    const github = fakeGitHub([
      Response.json({
        data: {
          addDiscussionComment: { comment: { url: "https://github.com/c#discussioncomment-1" } },
        },
      }),
    ]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    await expect(publisher.addComment("D_7", "Hello")).resolves.toEqual({
      url: "https://github.com/c#discussioncomment-1",
    });
    expect(github.calls[0]?.query).toContain("addDiscussionComment");
    expect(github.calls[0]?.variables).toEqual({ input: { discussionId: "D_7", body: "Hello" } });
  });

  it("reports a comment response without a comment", async () => {
    const github = fakeGitHub([Response.json({ data: { addDiscussionComment: null } })]);
    const publisher = new GitHubDiscussionPublisher(tokens, repository, slugs, github.fetchFn);
    await expect(publisher.addComment("D_7", "Hello")).rejects.toThrow(/no comment/);
  });
});
