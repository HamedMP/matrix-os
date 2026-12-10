import type { StudioSourceControlDraftNotReady } from "@matrix-os/contracts/studio";
import { DANGER_TEXT_COLOR, WARNING_TEXT_COLOR } from "../status-text.js";
import type { SourceControlDiffLine, SourceControlFile, SourceControlFileStatus, SourceControlHunk, SourceControlPort, SourceControlStatus } from "./source-control-port.js";

export const SOURCE_CONTROL_STATUS_LABEL: Record<SourceControlFileStatus, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  U: "Untracked",
};

/** Status letter colours: Studio tint text tokens, with the shared accessible danger and warning colours. */
export const SOURCE_CONTROL_STATUS_COLOR: Record<SourceControlFileStatus, string> = {
  M: "var(--studio-tint-text-info, currentColor)",
  A: "var(--studio-tint-text-done, currentColor)",
  D: DANGER_TEXT_COLOR,
  R: "var(--studio-tint-text-working, currentColor)",
  U: WARNING_TEXT_COLOR,
};

const HARNESS_NAMES: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex", matrix: "Matrix AI", opencode: "OpenCode", pi: "Pi", hermes: "Hermes", openclaw: "OpenClaw" };

/** The disabled "Ask … to write the message" hint, from the lookup's reason (fixed copy; never server text). */
export function draftNotReadyCopy(reason: StudioSourceControlDraftNotReady | null, harness: string | null): string {
  const name = harness ? HARNESS_NAMES[harness] : undefined;
  switch (reason) {
    case "sign_in": return name ? `Sign in to ${name} to draft messages.` : "Sign in to your AI account to draft messages.";
    case "not_funded": return "Add Matrix AI credit to draft messages.";
    case "no_default": return "Choose a default AI in Settings to draft messages.";
    case "unsupported": return `${name ?? "This AI"} can't draft messages yet. Choose another default in Settings.`;
    case "unavailable": return "Drafting messages is unavailable right now.";
    // Phase A answers no reason: only a funded Matrix AI default drafts.
    default: return SOURCE_CONTROL_COPY.draftNotReady;
  }
}

export const SOURCE_CONTROL_COPY = {
  draftNotReady: "Set a Matrix AI default in Settings to draft messages.",
  emptyTitle: "No changes",
  emptyDescription: "Edits on this branch show up here, ready to commit.",
  loadError: "Couldn't load changes. Try again.",
  loadErrorTitle: "Couldn't load changes",
  loadErrorDescription: "Check that this computer is online.",
  notRepositoryTitle: "This project isn't a Git repository",
  notRepositoryDescription: "Run git init in its folder to see its changes here.",
  diffError: "Couldn't load this diff.",
  commitError: "Couldn't commit. Try again.",
  actionError: "That didn't work. Try again.",
  pickFile: "Click a file for diff.",
  messagePlaceholder: "Commit message",
} as const;

export function fileName(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(index + 1) : path;
}

export function changeTotals(files: readonly SourceControlFile[]): { additions: number; deletions: number } {
  return files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), { additions: 0, deletions: 0 });
}

/** "3 files · +18 −4" (3h.1 diff toolbar). */
export function changeSummary(files: readonly SourceControlFile[]): string {
  const { additions, deletions } = changeTotals(files);
  return `${files.length} ${files.length === 1 ? "file" : "files"} · +${additions} −${deletions}`;
}

export function commitLabel(count: number): string {
  return `Commit ${count} ${count === 1 ? "file" : "files"}`;
}

/** The base without its remote: "origin/main" → "main". */
export function baseName(base: string | null): string | null {
  if (!base) return null;
  const index = base.indexOf("/");
  return index >= 0 ? base.slice(index + 1) : base;
}

/** "fix-ci · 2 ahead of main" (83.7 branch row). */
export function branchLine(status: SourceControlStatus): string {
  const base = baseName(status.base);
  if (!base) return status.branch;
  const parts: string[] = [];
  if (status.ahead > 0) parts.push(`${status.ahead} ahead`);
  if (status.behind > 0) parts.push(`${status.behind} behind`);
  return parts.length > 0 ? `${status.branch} · ${parts.join(", ")} of ${base}` : `${status.branch} · up to date with ${base}`;
}

export interface SplitDiffRow {
  left: SourceControlDiffLine | null;
  right: SourceControlDiffLine | null;
}

/** Pairs each run of removed lines with the added lines after it, for the Split view. */
export function splitDiffRows(hunk: SourceControlHunk): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let index = 0;
  while (index < hunk.lines.length) {
    const current = hunk.lines[index]!;
    if (current.kind === "context") {
      rows.push({ left: current, right: current });
      index += 1;
      continue;
    }
    const removed: SourceControlDiffLine[] = [];
    const added: SourceControlDiffLine[] = [];
    while (index < hunk.lines.length && hunk.lines[index]!.kind === "del") removed.push(hunk.lines[index++]!);
    while (index < hunk.lines.length && hunk.lines[index]!.kind === "add") added.push(hunk.lines[index++]!);
    for (let row = 0; row < Math.max(removed.length, added.length); row += 1) {
      rows.push({ left: removed[row] ?? null, right: added[row] ?? null });
    }
  }
  return rows;
}

/** A PR link the panel may render: https on github.com only; anything else stays plain text. */
export function pullRequestHref(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") ? parsed.toString() : null;
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** Push and Pull are offered only when the port has them and the repo can sync (a remote; an upstream to pull). */
export function canPush(port: Pick<SourceControlPort, "push">, status: SourceControlStatus): boolean {
  return Boolean(port.push) && status.sync?.push !== false;
}
export function canPull(port: Pick<SourceControlPort, "pull">, status: SourceControlStatus): boolean {
  return Boolean(port.pull) && status.sync?.pull !== false;
}

/** "Create draft PR" / "Commit and open PR" only when the port can and the project can open one (GitHub, a remote). */
export function canOpenPullRequest(port: Pick<SourceControlPort, "createDraftPullRequest">, status: SourceControlStatus): boolean {
  return Boolean(port.createDraftPullRequest) && status.sync?.pullRequest !== false;
}
