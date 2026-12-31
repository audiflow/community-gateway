import { describe, expect, it } from "vitest";
import {
  DiskCachedGrounding,
  type FetchText,
  fullTtlMs,
  groundingFiles,
  keywords,
  partialTtlMs,
  selectDocuments,
  stripFrontmatter,
} from "../src/grounding.ts";
import { useTempDir } from "./temp.ts";

const tempDir = useTempDir();
const files = [
  { repository: "audiflow/audiflow", path: "docs/fr/09-sleep-timer.md" },
  { repository: "audiflow/audiflow", path: "docs/fr/07-stations.md" },
];

function fakeFetch(failing: ReadonlySet<string> = new Set()): {
  fetchFn: FetchText;
  urls: string[];
} {
  const urls: string[] = [];
  const fetchFn: FetchText = async (url) => {
    urls.push(url);
    if ([...failing].some((part) => url.includes(part)))
      return { ok: false, status: 503, text: "" };
    return { ok: true, status: 200, text: "---\nkusara: x\n---\n# Title\nbody" };
  };
  return { fetchFn, urls };
}

describe("groundingFiles", () => {
  it("leaves out the historical voice commands spec", () => {
    expect(groundingFiles.some((f) => f.path.includes("10-voice-commands"))).toBe(false);
    expect(groundingFiles.some((f) => f.path === "docs/fr/09-sleep-timer.md")).toBe(true);
  });
});

describe("DiskCachedGrounding", () => {
  it("fetches raw files once and serves the disk cache within the TTL", async () => {
    let clock = 0;
    const cachePath = `${await tempDir()}/cache.json`;
    const { fetchFn, urls } = fakeFetch();
    const source = () => new DiskCachedGrounding({ cachePath, now: () => clock, fetchFn, files });
    const docs = await source().documents();
    expect(docs).toEqual([
      {
        url: "https://github.com/audiflow/audiflow/blob/main/docs/fr/09-sleep-timer.md",
        title: "Title",
        text: "# Title\nbody",
      },
      expect.objectContaining({ title: "Title" }),
    ]);
    expect(urls[0]).toBe(
      "https://raw.githubusercontent.com/audiflow/audiflow/main/docs/fr/09-sleep-timer.md",
    );
    clock = fullTtlMs - 1;
    await source().documents();
    expect(urls).toHaveLength(2);
    clock = fullTtlMs;
    await source().documents();
    expect(urls).toHaveLength(4);
  });

  it("keeps a partial load only briefly", async () => {
    let clock = 0;
    const cachePath = `${await tempDir()}/cache.json`;
    const { fetchFn, urls } = fakeFetch(new Set(["07-stations"]));
    const source = new DiskCachedGrounding({ cachePath, now: () => clock, fetchFn, files });
    expect(await source.documents()).toHaveLength(1);
    clock = partialTtlMs;
    await source.documents();
    expect(urls).toHaveLength(4);
  });

  it("falls back to an expired cache when every fetch fails, and fails without one", async () => {
    let clock = 0;
    const cachePath = `${await tempDir()}/cache.json`;
    await new DiskCachedGrounding({
      cachePath,
      now: () => clock,
      fetchFn: fakeFetch().fetchFn,
      files,
    }).documents();
    clock = fullTtlMs * 2;
    const down = fakeFetch(new Set(["docs"])).fetchFn;
    expect(
      await new DiskCachedGrounding({
        cachePath,
        now: () => clock,
        fetchFn: down,
        files,
      }).documents(),
    ).toHaveLength(2);
    const empty = `${await tempDir()}/none.json`;
    await expect(
      new DiskCachedGrounding({
        cachePath: empty,
        now: () => clock,
        fetchFn: down,
        files,
      }).documents(),
    ).rejects.toThrow("no grounding document");
  });
});

describe("selection helpers", () => {
  it("strips kusara frontmatter", () => {
    expect(stripFrontmatter("---\na: b\n---\n# T")).toBe("# T");
    expect(stripFrontmatter("# T")).toBe("# T");
  });

  it("ranks documents by overlap and keeps the budget", () => {
    const docs = [
      { url: "a", title: "Stations", text: "station playlist" },
      { url: "b", title: "Sleep timer", text: "sleep timer fade" },
    ];
    expect(selectDocuments(docs, "sleep timer").map((d) => d.url)).toEqual(["b", "a"]);
    expect(selectDocuments(docs, "sleep timer", 20).map((d) => d.url)).toEqual(["b"]);
  });

  it("splits Japanese into two-character windows", () => {
    expect(keywords("スリープ")).toEqual(["スリ", "リー", "ープ"]);
  });
});
