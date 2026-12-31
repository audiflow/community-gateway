import { accessSync, constants, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const jobLabel = "com.audiflow.community-triage";

export interface PlistValues {
  node: string;
  cli: string;
  workingDirectory: string;
  path: string;
  logDir: string;
}

const placeholders: Readonly<Record<keyof PlistValues, string>> = {
  node: "__NODE__",
  cli: "__CLI__",
  workingDirectory: "__WORKING_DIRECTORY__",
  path: "__PATH__",
  logDir: "__LOG_DIR__",
};

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Fills the template; every value is XML-escaped, so a path cannot change the plist. */
export function renderPlist(template: string, values: PlistValues): string {
  let rendered = template;
  for (const key of Object.keys(placeholders) as (keyof PlistValues)[]) {
    if (!rendered.includes(placeholders[key])) {
      throw new Error(`Template has no ${placeholders[key]}`);
    }
    rendered = rendered.replaceAll(placeholders[key], escapeXml(values[key]));
  }
  return rendered;
}

/** Directories of the programs the job runs, then the system ones, without repeats. */
export function jobPath(programDirs: readonly string[]): string {
  const dirs = [...programDirs, "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...new Set(dirs)].join(":");
}

function findOnPath(program: string, path: string): string {
  for (const dir of path.split(delimiter)) {
    const candidate = join(dir, program);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this directory.
    }
  }
  throw new Error(`${program} is not on PATH; install it or pass --${program} <path>`);
}

function option(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

/**
 * Prints the plist for this checkout. Node is resolved to its real path because version
 * managers (fnm, nvm) put a per-shell symlink on PATH that disappears with the shell.
 */
function main(argv: readonly string[]): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const repository = resolve(here, "..", "..");
  const path = process.env.PATH ?? "";
  const node = realpathSync(option(argv, "--node") ?? process.execPath);
  const claude = option(argv, "--claude") ?? findOnPath("claude", path);
  const gh = option(argv, "--gh") ?? findOnPath("gh", path);
  const template = readFileSync(
    join(repository, "mac-triage", "launchd", `${jobLabel}.plist.template`),
    "utf8",
  );
  process.stdout.write(
    renderPlist(template, {
      node,
      cli: join(repository, "mac-triage", "src", "cli.ts"),
      workingDirectory: repository,
      path: jobPath([dirname(node), dirname(claude), dirname(gh)]),
      logDir: join(homedir(), "Library", "Logs", "audiflow-community-triage"),
    }),
  );
}

if (import.meta.main) main(process.argv.slice(2));
