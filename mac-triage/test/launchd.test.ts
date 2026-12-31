import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { escapeXml, jobPath, renderPlist } from "../src/launchd.ts";

const template = readFileSync(
  new URL("../launchd/com.audiflow.community-triage.plist.template", import.meta.url),
  "utf8",
);
const values = {
  node: "/opt/node/bin/node",
  cli: "/Users/o/repo/mac-triage/src/cli.ts",
  workingDirectory: "/Users/o/repo",
  path: "/opt/node/bin:/usr/bin",
  logDir: "/Users/o/Library/Logs/audiflow-community-triage",
};

describe("renderPlist", () => {
  it("fills every placeholder", () => {
    const plist = renderPlist(template, values);
    expect(plist).not.toMatch(/__[A-Z_]+__/);
    expect(plist).toContain("<string>/opt/node/bin/node</string>");
    expect(plist).toContain("<integer>300</integer>");
  });

  it("escapes values so a path cannot add plist keys", () => {
    const plist = renderPlist(template, { ...values, cli: "/a</string><key>x</key>&" });
    expect(plist).toContain("<string>/a&lt;/string&gt;&lt;key&gt;x&lt;/key&gt;&amp;</string>");
    expect(escapeXml("'\"")).toBe("&apos;&quot;");
  });

  it("fails on a template without the placeholders", () => {
    expect(() => renderPlist("<plist/>", values)).toThrow("__NODE__");
  });
});

describe("jobPath", () => {
  it("lists program directories first, without repeats", () => {
    expect(jobPath(["/opt/bin", "/opt/bin", "/usr/bin"])).toBe(
      "/opt/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    );
  });
});
