import { describe, expect, it } from "vitest";
import {
  contentsEntry,
  DiskCachedGrounding,
  documentId,
  type FetchText,
  fallbackSelection,
  fitDocuments,
  fullTtlMs,
  type GroundingDocument,
  groundingBudgetChars,
  groundingFiles,
  partialTtlMs,
  perDocumentMaxChars,
  stripFrontmatter,
  tableOfContents,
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

describe("stripFrontmatter", () => {
  it("strips kusara frontmatter", () => {
    expect(stripFrontmatter("---\na: b\n---\n# T")).toBe("# T");
    expect(stripFrontmatter("# T")).toBe("# T");
  });
});

const fr = (name: string, text = "# T\nbody"): GroundingDocument => ({
  url: `https://github.com/audiflow/audiflow/blob/main/docs/fr/${name}.md`,
  title: name,
  text,
});

describe("documentId", () => {
  it("names the repository and the path without .md", () => {
    expect(documentId(fr("09-sleep-timer"))).toBe("audiflow/docs/fr/09-sleep-timer");
    expect(
      documentId({ url: "https://github.com/audiflow/audiflow-preset/blob/main/README.md" }),
    ).toBe("audiflow-preset/README");
  });
});

describe("contentsEntry", () => {
  it("keeps the summary and ## / ### headings, not frontmatter, the title or code", () => {
    const fence = "`".repeat(3);
    const text = [
      "---",
      "kusara:",
      "  id: fr-09",
      "## Not a heading",
      "---",
      "# FR 09: Sleep timer",
      "",
      "> Ends playback after a chosen condition,",
      "> with a fade-out.",
      "",
      "## Purpose",
      "",
      "People fall asleep.",
      `${fence}bash`,
      "## shell comment",
      fence,
      "### End of episode",
      "#### Too deep",
    ].join("\n");
    expect(contentsEntry(fr("09-sleep-timer", text))).toEqual({
      id: "audiflow/docs/fr/09-sleep-timer",
      title: "09-sleep-timer",
      summary: "Ends playback after a chosen condition, with a fade-out.",
      headings: ["## Purpose", "### End of episode"],
    });
  });

  it("caps the summary and lists every document", () => {
    const long = fr("01-app-foundation", `# T\n\n${"word ".repeat(200)}\n\n## Purpose`);
    expect(contentsEntry(long).summary.length).toBe(300);
    expect(tableOfContents([long, fr("07-stations")]).map((e) => e.id)).toEqual([
      "audiflow/docs/fr/01-app-foundation",
      "audiflow/docs/fr/07-stations",
    ]);
  });
});

describe("fitDocuments", () => {
  const docs = [fr("01-a", "a".repeat(30)), fr("02-b", "b".repeat(50)), fr("03-c", "c".repeat(10))];
  const ids = (selected: GroundingDocument[]) => selected.map(documentId);

  it("keeps the selected order and skips unknown ids", () => {
    const selected = fitDocuments(docs, ["audiflow/docs/fr/03-c", "nope", "audiflow/docs/fr/01-a"]);
    expect(ids(selected)).toEqual(["audiflow/docs/fr/03-c", "audiflow/docs/fr/01-a"]);
  });

  it("cuts each document to the cap and leaves out what would pass the budget", () => {
    const all = ["audiflow/docs/fr/01-a", "audiflow/docs/fr/02-b", "audiflow/docs/fr/03-c"];
    const selected = fitDocuments(docs, all, { perDocumentMaxChars: 40, budgetChars: 75 });
    expect(ids(selected)).toEqual(["audiflow/docs/fr/01-a", "audiflow/docs/fr/02-b"]);
    expect(selected.map((d) => d.text.length)).toEqual([30, 40]);
    const tight = fitDocuments(docs, all, { perDocumentMaxChars: 40, budgetChars: 45 });
    expect(ids(tight)).toEqual(["audiflow/docs/fr/01-a", "audiflow/docs/fr/03-c"]);
  });

  it("sends whole FR docs by default: the cap fits the largest, the budget several", () => {
    const large = fr("04-audio-playback", "x".repeat(29_000));
    expect(fitDocuments([large], [documentId(large)])[0]?.text).toHaveLength(29_000);
    expect(perDocumentMaxChars * 2).toBeLessThanOrEqual(groundingBudgetChars);
  });
});

describe("fallbackSelection", () => {
  it("uses the overview docs that are loaded, else the first document", () => {
    const preset = {
      url: "https://github.com/audiflow/audiflow-preset/blob/main/docs/overview.md",
      title: "Overview",
      text: "",
    };
    expect(fallbackSelection([fr("09-sleep-timer"), fr("01-app-foundation"), preset])).toEqual([
      "audiflow/docs/fr/01-app-foundation",
      "audiflow-preset/docs/overview",
    ]);
    expect(fallbackSelection([fr("09-sleep-timer")])).toEqual(["audiflow/docs/fr/09-sleep-timer"]);
    expect(fallbackSelection([])).toEqual([]);
  });
});
