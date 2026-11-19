/**
 * Board data model, mirroring specs/2699-project-task-board section 1.
 * These types move to `@matrix-os/contracts` (as Zod schemas) once the gateway
 * routes exist; until then the UI and its fixture client share them from here.
 */

export const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "canceled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The statuses shown as board columns; `canceled` sits behind a filter. */
export const BOARD_COLUMN_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done"] as const satisfies readonly TaskStatus[];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog", todo: "To do", in_progress: "In progress", in_review: "In review", done: "Done", canceled: "Canceled",
};

export const TASK_PRIORITIES = ["none", "low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = {
  none: "No priority", low: "Low", normal: "Normal", high: "High", urgent: "Urgent",
};

/** Higher sorts first in the list view. */
export const TASK_PRIORITY_WEIGHT: Record<TaskPriority, number> = { none: 0, low: 1, normal: 2, high: 3, urgent: 4 };

/** Herdr's per-session agent status words (spec 2692 / 2697). */
export type TaskAgentStatus = "idle" | "working" | "done" | "blocked" | "error";

/** `user:<id>`, `agent:<AgentSessionRef>` or `system:<source>`. */
export type ActorRef = `user:${string}` | `agent:${string}` | `system:${string}`;

export interface BoardMember {
  actor: ActorRef;
  name: string;
  /** Short handle used for `@` mentions. */
  handle: string;
  avatarUrl?: string;
}

export interface TaskSession {
  /** `chat_<id>` or `term.<workspace>.<tab>`. */
  ref: string;
  kind: "chat" | "terminal";
  title: string;
  role: "main" | "extra";
  agentStatus: TaskAgentStatus;
  /** Harness label, for example "Claude Code" or "Codex". */
  harness?: string;
}

export type PullRequestState = "open" | "draft" | "merged" | "closed";
export type PullRequestChecks = "passing" | "failing" | "pending" | "none";
export type PullRequestReview = "approved" | "changes_requested" | "review_required" | "none";

export interface TaskPullRequest {
  number: number;
  url: string;
  state: PullRequestState;
  checks: PullRequestChecks;
  review: PullRequestReview;
}

export interface TaskExternalLink {
  provider: "linear";
  key: string;
  url: string;
}

export interface ProjectTask {
  id: string;
  projectId: string;
  number: number;
  title: string;
  /** Markdown. */
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  /** Fractional index; lexicographic order within a status. */
  rank: string;
  assignee: ActorRef | null;
  labels: readonly string[];
  parentTaskId: string | null;
  /** Tasks that block this one. */
  blockedBy: readonly string[];
  dueAt: string | null;
  branch: string | null;
  pullRequest: TaskPullRequest | null;
  externalLink: TaskExternalLink | null;
  sessions: readonly TaskSession[];
  commentCount: number;
  createdBy: ActorRef;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  revision: number;
}

export interface TaskComment {
  id: string;
  taskId: string;
  author: ActorRef;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

export type TaskActivityKind =
  | "created" | "moved" | "assigned" | "priority_changed" | "labels_changed" | "renamed"
  | "session_started" | "session_attached" | "pr_opened" | "pr_merged" | "archived" | "unarchived" | "synced";

export interface TaskActivity {
  seq: number;
  taskId: string;
  actor: ActorRef;
  kind: TaskActivityKind;
  /** Short, already-safe description of the change, for example "To do → In progress". */
  summary: string;
  at: string;
}

export interface BoardSettings {
  projectId: string;
  taskKey: string;
  linearConnected: boolean;
  automation: { startMovesToInProgress: boolean; prOpenMovesToReview: boolean; prMergeMovesToDone: boolean };
}
