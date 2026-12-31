import { describe, expect, it } from "vitest";
import { parseCategorySlugs, parseRepository } from "../src/config";
import { ConfigurationError } from "../src/env";

describe("parseRepository", () => {
  it("splits owner and name", () => {
    expect(parseRepository("audiflow/community")).toEqual({ owner: "audiflow", name: "community" });
  });

  it("rejects anything else", () => {
    expect(() => parseRepository("community")).toThrow(ConfigurationError);
    expect(() => parseRepository("a/b/c")).toThrow(ConfigurationError);
  });
});

describe("parseCategorySlugs", () => {
  const slugs = { question: "q-a", bug: "bugs", feature: "ideas", preset: "presets" };

  it("accepts a slug for every category", () => {
    expect(parseCategorySlugs(slugs)).toEqual(slugs);
  });

  it("names the category whose slug is missing", () => {
    expect(() => parseCategorySlugs({ ...slugs, preset: "" })).toThrow(/"preset"/);
    expect(() => parseCategorySlugs("q-a")).toThrow(ConfigurationError);
  });
});
