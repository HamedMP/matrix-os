import type { StudioSourceControlDraftNotReady } from "@matrix-os/contracts/studio";
// swarm-stub: source-control backend (WS-5, D22) — wire to gateway git routes after the skeleton

/** Git status letters shown in Studio's Changes views (Figma 3h.1 `3052:14429`, 83.7 `3246:204282`). */
export type SourceControlFileStatus = "M" | "A" | "D" | "R" | "U";

export interface SourceControlFile {
  path: string;
  status: SourceControlFileStatus;
  additions: number;
  deletions: number;
}

export interface SourceControlPullRequest {
  number: number;
  title: string;
  /** The PR page. Linked only when it is an https URL on github.com (`pullRequestHref`). */
  url?: string;
  draft?: boolean;
}

export interface SourceControlStatus {
  branch: string;
  /** The branch the diff compares against ("origin/main"); null when the branch has no upstream. */
  base: string | null;
  ahead: number;
  behind: number;
  files: SourceControlFile[];
  pullRequest: SourceControlPullRequest | null;
  /** The agent working on this branch, named in "Ask claude to write the message". */
  sessionAgent?: string | null;
  /** Whether Push (a remote) and Pull (an upstream) can work; unset means the port's actions decide alone. */
  sync?: { push: boolean; pull: boolean; pullRequest?: boolean };
}

export type SourceControlDiffLineKind = "context" | "add" | "del";

export interface SourceControlDiffLine {
  kind: SourceControlDiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface SourceControlHunk {
  header: string;
  lines: SourceControlDiffLine[];
}

export interface SourceControlDiff {
  path: string;
  hunks: SourceControlHunk[];
}

export interface SourceControlCommitOptions {
  /** Only these paths are committed; omitted means every changed file. */
  paths?: readonly string[];
}

/**
 * The data port behind the Changes views. Required: status, diff and commit. The optional actions show their
 * buttons only when the host supports them, so a view never offers an action that cannot run.
 */
export interface SourceControlPort {
  getStatus(): Promise<SourceControlStatus>;
  getDiff(path: string): Promise<SourceControlDiff>;
  commit(message: string, options?: SourceControlCommitOptions): Promise<{ commitId: string }>;
  push?(): Promise<void>;
  pull?(): Promise<void>;
  createDraftPullRequest?(): Promise<SourceControlPullRequest>;
  /** 3h.1 "Ask claude to write the message" for these paths (all when unnamed); `signal` stops it. */
  suggestCommitMessage?(options?: { paths?: readonly string[]; signal?: AbortSignal }): Promise<string>;
  /** Who would draft the message (the owner's default route), or not ready. Without it the view uses `sessionAgent`. */
  getDraftAgent?(): Promise<{ ready: boolean; label: string | null; reason?: StudioSourceControlDraftNotReady | null; harness?: string | null }>;
}

export const SOURCE_CONTROL_MESSAGE_MAX = 5000;

const TERMINAL = "packages/gateway/src/terminal";

const line = (kind: SourceControlDiffLineKind, oldLine: number | null, newLine: number | null, text: string): SourceControlDiffLine => ({ kind, oldLine, newLine, text });

/** 3h.1 `3052:14429`: three files on fix-ci, +18 −4 against origin/main. */
export const SOURCE_CONTROL_FIXTURE_STATUS: SourceControlStatus = {
  branch: "fix-ci",
  base: "origin/main",
  ahead: 2,
  behind: 0,
  sessionAgent: "claude",
  pullRequest: null,
  files: [
    { path: `${TERMINAL}/reconnect.ts`, status: "M", additions: 3, deletions: 2 },
    { path: `${TERMINAL}/reconnect-timer.ts`, status: "A", additions: 12, deletions: 0 },
    { path: `${TERMINAL}/reconnect.test.ts`, status: "M", additions: 3, deletions: 2 },
  ],
};

/** 83.7 `3246:204282`: the right-panel Changes tab's three files. */
export const SOURCE_CONTROL_PANEL_FIXTURE_STATUS: SourceControlStatus = {
  branch: "fix-ci",
  base: "origin/main",
  ahead: 2,
  behind: 0,
  sessionAgent: "claude",
  pullRequest: null,
  files: [
    { path: `${TERMINAL}/reconnect.ts`, status: "M", additions: 2, deletions: 1 },
    { path: `${TERMINAL}/reconnect.test.ts`, status: "A", additions: 18, deletions: 0 },
    { path: "CHANGELOG.md", status: "M", additions: 1, deletions: 0 },
  ],
};

export const SOURCE_CONTROL_FIXTURE_DIFFS: Readonly<Record<string, SourceControlDiff>> = {
  [`${TERMINAL}/reconnect.ts`]: {
    path: `${TERMINAL}/reconnect.ts`,
    hunks: [{
      header: "@@ -38,6 +38,7 @@ export function attach",
      lines: [
        line("context", 38, 38, "export function attach(url: string, deps: Deps) {"),
        line("context", 39, 39, "  let attempts = 0;"),
        line("del", 40, null, "  const socket = connect(url);"),
        line("del", 41, null, "  setTimeout(reconnect, 2000);"),
        line("add", null, 40, "  const socket = connect(url, { signal: deps.signal });"),
        line("add", null, 41, "  const timer = deps.timer ?? setTimeout;"),
        line("add", null, 42, "  socket.once(\"close\", () => timer(reconnect, 2000));"),
        line("context", 42, 43, "  return socket;"),
        line("context", 43, 44, "}"),
      ],
    }],
  },
  [`${TERMINAL}/reconnect-timer.ts`]: {
    path: `${TERMINAL}/reconnect-timer.ts`,
    hunks: [{
      header: "@@ -0,0 +1,12 @@",
      lines: [
        "export type Timer = (run: () => void, ms: number) => unknown;",
        "",
        "export interface ReconnectTimerOptions {",
        "  baseMs: number;",
        "  maxMs: number;",
        "}",
        "",
        "export function backoff(attempt: number, options: ReconnectTimerOptions): number {",
        "  const ms = options.baseMs * 2 ** attempt;",
        "  return Math.min(ms, options.maxMs);",
        "}",
        "",
      ].map((text, index) => line("add", null, index + 1, text)),
    }],
  },
  [`${TERMINAL}/reconnect.test.ts`]: {
    path: `${TERMINAL}/reconnect.test.ts`,
    hunks: [{
      header: "@@ -12,6 +12,7 @@ describe(\"attach\"",
      lines: [
        line("context", 12, 12, "  it(\"reconnects after close\", async () => {"),
        line("del", 13, null, "    const socket = attach(url, deps);"),
        line("del", 14, null, "    await sleep(2000);"),
        line("add", null, 13, "    const timer = vi.fn();"),
        line("add", null, 14, "    const socket = attach(url, { ...deps, timer });"),
        line("add", null, 15, "    socket.emit(\"close\");"),
        line("context", 15, 16, "    expect(timer).toHaveBeenCalledOnce();"),
        line("context", 16, 17, "  });"),
      ],
    }],
  },
  "CHANGELOG.md": {
    path: "CHANGELOG.md",
    hunks: [{
      header: "@@ -3,6 +3,7 @@",
      lines: [
        line("context", 3, 3, "## Unreleased"),
        line("context", 4, 4, ""),
        line("add", null, 5, "- Terminal reconnect waits for the socket to close."),
        line("context", 5, 6, "- Faster Studio start."),
      ],
    }],
  },
};

export interface FixtureSourceControlOptions {
  status?: SourceControlStatus;
  diffs?: Readonly<Record<string, SourceControlDiff>>;
}

const clone = (status: SourceControlStatus): SourceControlStatus => ({ ...status, files: status.files.map((file) => ({ ...file })) });

/**
 * In-memory port with the Figma content. Commit drops the committed files and moves the branch one commit
 * ahead; push clears "ahead"; a draft pull request is opened once.
 */
export function createFixtureSourceControlPort(options: FixtureSourceControlOptions = {}): SourceControlPort {
  let status = clone(options.status ?? SOURCE_CONTROL_FIXTURE_STATUS);
  const diffs = options.diffs ?? SOURCE_CONTROL_FIXTURE_DIFFS;
  let commits = 0;
  return {
    async getStatus() { return clone(status); },
    async getDiff(path) {
      const diff = diffs[path];
      if (!status.files.some((file) => file.path === path) || !diff) throw new Error("diff not found");
      return { path: diff.path, hunks: diff.hunks.map((hunk) => ({ header: hunk.header, lines: hunk.lines.map((entry) => ({ ...entry })) })) };
    },
    async commit(message, commitOptions) {
      const trimmed = message.trim();
      if (!trimmed || trimmed.length > SOURCE_CONTROL_MESSAGE_MAX) throw new Error("invalid commit message");
      const paths = new Set(commitOptions?.paths ?? status.files.map((file) => file.path));
      if (paths.size === 0) throw new Error("nothing to commit");
      commits += 1;
      status = { ...status, ahead: status.ahead + 1, files: status.files.filter((file) => !paths.has(file.path)) };
      return { commitId: `fixture-${commits}` };
    },
    async push() { status = { ...status, ahead: 0 }; },
    async pull() { status = { ...status, behind: 0 }; },
    async createDraftPullRequest() {
      status = { ...status, pullRequest: status.pullRequest ?? { number: 1, title: status.branch, url: "https://github.com/matrix-os/fixture/pull/1", draft: true } };
      return status.pullRequest!;
    },
    async suggestCommitMessage() { return "fix(terminal): wait for close before reconnecting"; },
  };
}
