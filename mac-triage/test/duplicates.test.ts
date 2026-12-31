import { describe, expect, it } from "vitest";
import { findDuplicateCandidates, maxCandidates, searchTerms } from "../src/duplicates.ts";
import { discussion, FakeGitHub } from "./fakes.ts";

describe("searchTerms", () => {
  it("keeps only letters and digits, so qualifiers cannot widen the search", () => {
    expect(searchTerms("repo:evil/x is:open Sleep-timer", "")).toEqual([
      "repo",
      "evil",
      "open",
      "sleep",
      "timer",
    ]);
  });

  it("adds body words when the title is short and caps the count", () => {
    expect(searchTerms("Help", "sleep timer stops early")).toEqual([
      "help",
      "sleep",
      "timer",
      "stops",
      "early",
    ]);
    expect(searchTerms("a1 b2 c3 d4 e5 f6 g7 h8", "")).toHaveLength(6);
  });
});

describe("findDuplicateCandidates", () => {
  it("drops the discussion itself and caps the candidates", async () => {
    const github = new FakeGitHub();
    github.searchHits = Array.from({ length: 8 }, (_, index) => ({
      id: `D_${index + 1}`,
      number: index + 1,
      title: "t",
      url: `https://github.com/audiflow/community/discussions/${index + 1}`,
      bodyText: "x".repeat(1000),
    }));
    const found = await findDuplicateCandidates(github, discussion({ number: 2, id: "D_2" }));
    expect(found.map((c) => c.number)).toEqual([1, 3, 4, 5, 6]);
    expect(found).toHaveLength(maxCandidates);
    expect(found[0]?.excerpt).toHaveLength(600);
  });
});
