import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type PostFollowUp,
  type PublishedPost,
  presetRequestFollowUp,
  runFollowUps,
} from "../src/follow-up/seams";

const post: PublishedPost = {
  postId: "post-1",
  discussion: { id: "D_1", url: "https://github.com/audiflow/community/discussions/1" },
  category: "preset",
  title: "Add a preset for my show",
  body: "Feed: https://example.com/feed.xml",
  locale: "en",
  hasEmail: false,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("presetRequestFollowUp", () => {
  it("hands off preset requests only", async () => {
    const handedOff: string[] = [];
    const followUp = presetRequestFollowUp({
      handOff: async (p) => {
        handedOff.push(p.postId);
      },
    });
    await followUp.afterPublish(post);
    await followUp.afterPublish({ ...post, postId: "post-2", category: "bug" });
    expect(handedOff).toEqual(["post-1"]);
  });
});

describe("runFollowUps", () => {
  it("runs every follow-up even when one fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ran: string[] = [];
    const failing: PostFollowUp = {
      name: "failing",
      afterPublish: async () => {
        throw new Error("boom");
      },
    };
    const working: PostFollowUp = {
      name: "working",
      afterPublish: async (p) => {
        ran.push(p.postId);
      },
    };
    await expect(runFollowUps([failing, working], post)).resolves.toBeUndefined();
    expect(ran).toEqual(["post-1"]);
    expect(console.error).toHaveBeenCalledOnce();
  });
});
