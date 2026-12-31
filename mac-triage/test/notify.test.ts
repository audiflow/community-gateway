import { describe, expect, it } from "vitest";
import {
  draftReadyMessage,
  notificationScript,
  notificationText,
  OsascriptNotifier,
  osascriptArgs,
} from "../src/notify.ts";
import { FakeRunner, ok } from "./fakes.ts";

describe("notifications", () => {
  it("passes the text as arguments to a constant script", () => {
    const hostile = 'x" & (do shell script "rm -rf ~") & "\\';
    const args = osascriptArgs("title", hostile);
    expect(args.slice(0, 6)).toEqual(notificationScript.flatMap((line) => ["-e", line]));
    expect(args.slice(6)).toEqual([hostile, "title"]);
    expect(notificationScript.join("\n")).not.toContain("do shell script");
  });

  it("keeps a notification to one bounded line", () => {
    expect(notificationText("a\nb\u{7}c")).toBe("a b c");
    expect([...notificationText("x".repeat(500))]).toHaveLength(200);
  });

  it("names only the discussion number", () => {
    expect(draftReadyMessage(42)).toBe("Draft reply ready for discussion #42");
    expect(() => draftReadyMessage(0)).toThrow();
    expect(() => draftReadyMessage(1.5)).toThrow();
  });

  it("runs osascript by absolute path", async () => {
    const runner = new FakeRunner(() => ok(""));
    await new OsascriptNotifier(runner).notify("t", "m");
    expect(runner.calls[0]?.command).toBe("/usr/bin/osascript");
  });
});
