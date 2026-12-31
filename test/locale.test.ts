import { describe, expect, it } from "vitest";
import { pickLocale } from "../src/i18n/locale";

describe("pickLocale", () => {
  it("prefers an explicit lang parameter", () => {
    expect(pickLocale("ja", "en-US,en;q=0.9")).toBe("ja");
    expect(pickLocale("EN", "ja")).toBe("en");
  });

  it("ignores an unsupported lang and falls back to Accept-Language", () => {
    expect(pickLocale("fr", "ja-JP,ja;q=0.9")).toBe("ja");
  });

  it("picks the highest-quality supported language", () => {
    expect(pickLocale(null, "fr;q=1, en;q=0.5, ja;q=0.8")).toBe("ja");
    expect(pickLocale(null, "ja;q=0, en;q=0.1")).toBe("en");
  });

  it("keeps header order for equal quality", () => {
    expect(pickLocale(null, "en, ja")).toBe("en");
  });

  it("defaults to English", () => {
    expect(pickLocale(null, null)).toBe("en");
    expect(pickLocale(null, "de-DE,fr")).toBe("en");
    expect(pickLocale("", "ja;q=0")).toBe("en");
  });
});
