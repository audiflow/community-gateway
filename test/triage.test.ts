import { describe, expect, it } from "vitest";
import { confidences, decideReply, triageKinds } from "../src/ai/triage";

describe("decideReply", () => {
  // Every kind against every confidence: only a high-confidence usage question posts now.
  const table = triageKinds.flatMap((kind) =>
    confidences.map((confidence) => ({
      kind,
      confidence,
      expected: kind === "usage_question" && confidence === "high" ? "post_now" : "draft",
    })),
  );

  it.each(table)(
    "$kind with $confidence confidence -> $expected",
    ({ kind, confidence, expected }) => {
      expect(decideReply({ kind, confidence })).toBe(expected);
    },
  );
});
