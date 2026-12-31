import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GitHubRawDocuments,
  type GroundingDocument,
  groundingFiles,
  keywords,
  selectDocuments,
  stripFrontmatter,
} from "../src/ai/grounding";
import { TtlCache } from "../src/cache";

afterEach(() => {
  vi.restoreAllMocks();
});

const doc = (title: string, text: string): GroundingDocument => ({
  url: `https://github.com/audiflow/audiflow/blob/main/docs/fr/${title}.md`,
  title,
  text,
});

describe("groundingFiles", () => {
  it("leaves out the historical voice commands spec", () => {
    expect(groundingFiles.some((f) => f.path.includes("voice"))).toBe(false);
    expect(groundingFiles).toContainEqual({
      repository: "audiflow/audiflow-preset",
      path: "docs/overview.md",
    });
  });
});

describe("selectDocuments", () => {
  const docs = [
    doc("library", "Library shows subscriptions."),
    doc("sleep-timer", "The sleep timer stops playback after a duration."),
    doc("downloads", "Downloads run over Wi-Fi."),
  ];

  it("ranks by keyword overlap and keeps the configured order for ties", () => {
    const selected = selectDocuments(docs, "How does the sleep timer work?");
    expect(selected.map((d) => d.title)).toEqual(["sleep-timer", "library", "downloads"]);
  });

  it("stays within the budget", () => {
    const selected = selectDocuments(docs, "sleep timer", 60);
    expect(selected.map((d) => d.title)).toEqual(["sleep-timer"]);
  });

  it("caps each document", () => {
    const [only] = selectDocuments([doc("big", "x".repeat(50_000))], "x");
    expect(only?.text).toHaveLength(16_000);
  });

  it("matches Japanese text by two-character windows", () => {
    expect(keywords("スリープタイマー")).toContain("タイ");
    const selected = selectDocuments(
      [doc("a", "ダウンロード"), doc("b", "スリープタイマー")],
      "タイマーの使い方",
    );
    expect(selected[0]?.title).toBe("b");
  });
});

describe("stripFrontmatter", () => {
  it("drops the leading metadata block only", () => {
    expect(stripFrontmatter("---\ntype: fr\n---\n# Title\n---\nrest")).toBe("# Title\n---\nrest");
    expect(stripFrontmatter("# No metadata")).toBe("# No metadata");
  });
});

describe("GitHubRawDocuments", () => {
  const files = [
    { repository: "audiflow/audiflow", path: "docs/fr/09-sleep-timer.md" },
    { repository: "audiflow/audiflow-preset", path: "README.md" },
  ];

  it("fetches raw files, links to the blob page and caches for the isolate", async () => {
    const urls: string[] = [];
    const fetchFn = async (url: string) => {
      urls.push(url);
      return new Response("---\nkusara: x\n---\n# Sleep timer\nText");
    };
    let now = 0;
    const source = new GitHubRawDocuments(new TtlCache(), () => now, files, fetchFn);

    const documents = await source.documents();
    expect(documents[0]).toEqual({
      url: "https://github.com/audiflow/audiflow/blob/main/docs/fr/09-sleep-timer.md",
      title: "Sleep timer",
      text: "# Sleep timer\nText",
    });
    expect(urls).toEqual([
      "https://raw.githubusercontent.com/audiflow/audiflow/main/docs/fr/09-sleep-timer.md",
      "https://raw.githubusercontent.com/audiflow/audiflow-preset/main/README.md",
    ]);
    now = 59 * 60 * 1000;
    await source.documents();
    expect(urls).toHaveLength(2);
    now = 61 * 60 * 1000;
    await source.documents();
    expect(urls).toHaveLength(4);
  });

  it("keeps a partial load only briefly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let calls = 0;
    const fetchFn = async (url: string) => {
      calls += 1;
      return url.endsWith("README.md")
        ? new Response("gone", { status: 404 })
        : new Response("# A");
    };
    let now = 0;
    const source = new GitHubRawDocuments(new TtlCache(), () => now, files, fetchFn);
    expect(await source.documents()).toHaveLength(1);
    now = 2 * 60 * 1000;
    await source.documents();
    expect(calls).toBe(4);
  });

  it("fails when nothing could be fetched", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchFn = async () => new Response("down", { status: 503 });
    const source = new GitHubRawDocuments(new TtlCache(), () => 0, files, fetchFn);
    await expect(source.documents()).rejects.toThrow(/no grounding document/);
  });
});
