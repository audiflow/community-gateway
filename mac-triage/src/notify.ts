import type { CommandRunner } from "./runner.ts";

/** Tells the owner something needs them; tests use a fake. */
export interface Notifier {
  notify(title: string, message: string): Promise<void>;
}

export const notificationTitle = "audiflow community triage";

/**
 * The AppleScript is constant and reads the text from its arguments, so no text is ever
 * parsed as AppleScript: quotes, backslashes or "& do shell script" in it stay text.
 */
export const notificationScript: readonly string[] = [
  "on run argv",
  "display notification (item 1 of argv) with title (item 2 of argv)",
  "end run",
];

const maxNotificationLength = 200;

/** Control characters are dropped and the text is capped: a notification is one line. */
export function notificationText(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
  const oneLine = text.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  return [...oneLine].slice(0, maxNotificationLength).join("");
}

export function osascriptArgs(title: string, message: string): string[] {
  return [
    ...notificationScript.flatMap((line) => ["-e", line]),
    notificationText(message),
    notificationText(title),
  ];
}

/** Messages carry only a discussion number, never post or model text. */
export function draftReadyMessage(number: number): string {
  return `Draft reply ready for discussion #${checkedNumber(number)}`;
}

export function gaveUpMessage(number: number): string {
  return `Triage failed repeatedly for discussion #${checkedNumber(number)}; see failures list`;
}

function checkedNumber(number: number): number {
  if (!Number.isSafeInteger(number) || number < 1)
    throw new Error(`Bad discussion number ${number}`);
  return number;
}

export class OsascriptNotifier implements Notifier {
  private readonly runner: CommandRunner;

  constructor(runner: CommandRunner) {
    this.runner = runner;
  }

  async notify(title: string, message: string): Promise<void> {
    const result = await this.runner.run("/usr/bin/osascript", osascriptArgs(title, message), {
      timeoutMs: 10_000,
    });
    if (result.exitCode !== 0) throw new Error(`osascript exited ${result.exitCode}`);
  }
}
