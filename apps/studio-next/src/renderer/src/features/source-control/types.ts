/**
 * Source control as Studio draws it (Figma 3h.1 `3052:14429`, 83.7 `3246:204282`, 3h.4 `3095:50701`).
 * The same shapes the shell's port uses (packages/ui source-control-port on fidelity), so the gateway's
 * `/api/studio/source-control/*` routes and the Figma fixture feed one set of views.
 */
export type FileStatus = "M" | "A" | "D" | "R" | "U";

export interface ChangedFile {
  path: string;
  status: FileStatus;
  additions: number;
  deletions: number;
}

export interface PullRequestRef {
  number: number;
  title: string;
  /** Linked only when it is an https github.com URL (`pullRequestHref`). */
  url?: string;
  draft?: boolean;
}

export interface RepoStatus {
  branch: string;
  /** What the branch compares against ("origin/main"); null without an upstream. */
  base: string | null;
  ahead: number;
  behind: number;
  files: ChangedFile[];
  pullRequest: PullRequestRef | null;
  /** More changed files than the list carries (the gateway caps it at 500). */
  truncated?: boolean;
  /** False when the project has no remote: Push and Pull are not offered. */
  hasRemote?: boolean;
}

export type DiffLineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk { header: string; lines: DiffLine[] }

export interface FileDiff {
  path: string;
  hunks: DiffHunk[];
  /** The diff was longer than the lines it carries, or binary: the card says so. */
  truncated?: boolean;
}

/** Where a repo lives: a project on a computer. `path` is the project's folder on that computer. */
export interface RepoRef {
  computer: string;
  slug: string;
  name: string;
  /** Gateway project id (`proj_…`). */
  id: string;
  /** Absolute folder on the computer (for the tests/CI routes); empty when the gateway didn't say. */
  path: string;
}

/**
 * The data behind the Changes views. `push`, `pull` and `createDraftPullRequest` are optional: a view
 * offers an action only when its port can run it, so nothing visible is dead.
 */
export interface SourceControlPort {
  status(signal?: AbortSignal): Promise<RepoStatus>;
  diff(path: string, signal?: AbortSignal): Promise<FileDiff>;
  commit(message: string, paths?: readonly string[]): Promise<{ commitId: string }>;
  push?(): Promise<void>;
  pull?(): Promise<void>;
  createDraftPullRequest?(): Promise<PullRequestRef>;
}

export const COMMIT_MESSAGE_MAX = 5000;
