import type { Triage } from "../../src/ai/triage.ts";
import type { Triager } from "../src/claude.ts";
import type { CommunityGitHub, Discussion, DiscussionSearchHit } from "../src/github.ts";
import type { GroundingDocument, GroundingSource } from "../src/grounding.ts";
import type { Notifier } from "../src/notify.ts";
import type { SelectionInput, TriageInput } from "../src/prompt.ts";
import type { CommandOptions, CommandResult, CommandRunner } from "../src/runner.ts";

export function discussion(overrides: Partial<Discussion> = {}): Discussion {
  const number = overrides.number ?? 1;
  return {
    id: `D_${number}`,
    number,
    title: "How do I set a sleep timer?",
    body: "I cannot find it.",
    url: `https://github.com/audiflow/community/discussions/${number}`,
    categorySlug: "q-a",
    createdAt: "2026-12-01T00:00:00Z",
    closed: false,
    locked: false,
    isAnswered: false,
    authorLogin: "community-gateway[bot]",
    authorAssociation: "NONE",
    labels: [],
    comments: [],
    ...overrides,
  };
}

export interface RecordedCall {
  command: string;
  args: readonly string[];
  options: CommandOptions;
}

/** Answers each call with the next scripted result, or a handler's result. */
export class FakeRunner implements CommandRunner {
  readonly calls: RecordedCall[] = [];
  private readonly handler: (call: RecordedCall) => CommandResult | Promise<CommandResult>;

  constructor(handler: (call: RecordedCall) => CommandResult | Promise<CommandResult>) {
    this.handler = handler;
  }

  async run(
    command: string,
    args: readonly string[],
    options: CommandOptions = {},
  ): Promise<CommandResult> {
    const call = { command, args, options };
    this.calls.push(call);
    return this.handler(call);
  }
}

export function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: "" };
}

export class FakeGitHub implements CommunityGitHub {
  discussions: Discussion[] = [];
  searchHits: DiscussionSearchHit[] = [];
  searchError: Error | undefined;
  commentError: Error | undefined;
  labelError: Error | undefined;
  readonly comments: { discussionId: string; body: string }[] = [];
  readonly labels: { discussionId: string; labels: readonly string[] }[] = [];
  readonly searches: (readonly string[])[] = [];

  async listDiscussions(): Promise<readonly Discussion[]> {
    return this.discussions;
  }

  async getDiscussion(number: number): Promise<Discussion> {
    const found = this.discussions.find((d) => d.number === number);
    if (!found) throw new Error(`#${number} not found`);
    return found;
  }

  async searchDiscussions(terms: readonly string[]): Promise<readonly DiscussionSearchHit[]> {
    this.searches.push(terms);
    if (this.searchError) throw this.searchError;
    return this.searchHits;
  }

  async addComment(discussionId: string, body: string): Promise<string> {
    if (this.commentError) throw this.commentError;
    this.comments.push({ discussionId, body });
    return `https://github.com/audiflow/community/discussions/1#discussioncomment-${this.comments.length}`;
  }

  async addLabels(discussionId: string, labels: readonly string[]): Promise<void> {
    if (this.labelError) throw this.labelError;
    this.labels.push({ discussionId, labels });
  }
}

export class FakeTriager implements Triager {
  readonly inputs: TriageInput[] = [];
  readonly selections: SelectionInput[] = [];
  private readonly answer: (input: TriageInput) => Triage;
  /** Picks the first offered document unless a test replaces it. */
  select: (input: SelectionInput) => string[] = (input) =>
    input.contents.slice(0, 1).map((entry) => entry.id);

  constructor(answer: (input: TriageInput) => Triage) {
    this.answer = answer;
  }

  async selectDocuments(input: SelectionInput): Promise<string[]> {
    this.selections.push(input);
    return this.select(input);
  }

  async triage(input: TriageInput): Promise<Triage> {
    this.inputs.push(input);
    return this.answer(input);
  }
}

export function triage(overrides: Partial<Triage> = {}): Triage {
  return {
    kind: "usage_question",
    confidence: "high",
    language: "en",
    reply: "Open the player and tap the moon icon.",
    duplicateOf: null,
    ...overrides,
  };
}

export class FakeGrounding implements GroundingSource {
  calls = 0;
  error: Error | undefined;
  docs: GroundingDocument[] = [
    {
      url: "https://github.com/audiflow/audiflow/blob/main/docs/fr/09-sleep-timer.md",
      title: "Sleep timer",
      text: "The sleep timer stops playback.",
    },
  ];

  async documents(): Promise<readonly GroundingDocument[]> {
    this.calls += 1;
    if (this.error) throw this.error;
    return this.docs;
  }
}

export class FakeNotifier implements Notifier {
  readonly sent: { title: string; message: string }[] = [];
  error: Error | undefined;

  async notify(title: string, message: string): Promise<void> {
    if (this.error) throw this.error;
    this.sent.push({ title, message });
  }
}
