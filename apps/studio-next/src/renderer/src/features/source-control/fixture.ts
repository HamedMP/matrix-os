import type { DiffLine, FileDiff, RepoRef, RepoStatus, SourceControlPort } from "./types";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only, never registered in a real session): the repo
 * drawn in Figma 3h.1 `3052:14429` / 83.7 `3246:204282`. Commit, push and pull change only this
 * in-memory copy.
 */
export const FIXTURE_REPO: RepoRef = { computer: "primary", id: "proj_fixture", slug: "matrix-os", name: "matrix-os", path: "/home/matrix/home/projects/matrix-os/repo" };

const T = "packages/gateway/src/terminal";
const line = (kind: DiffLine["kind"], oldLine: number | null, newLine: number | null, text: string): DiffLine => ({ kind, oldLine, newLine, text });

const STATUS: RepoStatus = {
  branch: "fix-ci",
  base: "origin/main",
  ahead: 2,
  behind: 0,
  pullRequest: null,
  truncated: false,
  hasRemote: true,
  files: [
    { path: `${T}/reconnect.ts`, status: "M", additions: 3, deletions: 2 },
    { path: `${T}/reconnect-timer.ts`, status: "A", additions: 12, deletions: 0 },
    { path: `${T}/reconnect.test.ts`, status: "M", additions: 3, deletions: 2 },
  ],
};

const DIFFS: Record<string, FileDiff> = {
  [`${T}/reconnect.ts`]: {
    path: `${T}/reconnect.ts`,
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
  [`${T}/reconnect-timer.ts`]: {
    path: `${T}/reconnect-timer.ts`,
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
  [`${T}/reconnect.test.ts`]: {
    path: `${T}/reconnect.test.ts`,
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
};

export const FIXTURE_COMMIT_MESSAGE = "fix(terminal): wait for close before reconnecting";

const copy = (status: RepoStatus): RepoStatus => ({ ...status, files: status.files.map((file) => ({ ...file })) });

export function fixturePort(): SourceControlPort {
  let status = copy(STATUS);
  let commits = 0;
  return {
    async status() { return copy(status); },
    async diff(path) {
      const diff = DIFFS[path];
      if (!diff || !status.files.some((file) => file.path === path)) throw new Error("no diff");
      return { path, hunks: diff.hunks.map((hunk) => ({ header: hunk.header, lines: hunk.lines.map((entry) => ({ ...entry })) })) };
    },
    async commit(message, paths) {
      if (!message.trim()) throw new Error("empty message");
      const picked = new Set(paths ?? status.files.map((file) => file.path));
      commits += 1;
      status = { ...status, ahead: status.ahead + 1, files: status.files.filter((file) => !picked.has(file.path)) };
      return { commitId: `fixture${commits}` };
    },
    async push() { status = { ...status, ahead: 0 }; },
    async pull() { status = { ...status, behind: 0 }; },
    async createDraftPullRequest() {
      status = { ...status, pullRequest: status.pullRequest ?? { number: 3761, title: FIXTURE_COMMIT_MESSAGE, url: "https://github.com/matrix-os/fixture/pull/3761", draft: true } };
      return status.pullRequest!;
    },
  };
}
