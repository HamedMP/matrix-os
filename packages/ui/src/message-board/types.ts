/**
 * Message Board view types (spec 2700). They mirror the gateway contract the
 * board routes will expose; until those contracts land in
 * `@matrix-os/contracts` they live here so the viewer and the fixture client
 * agree on one shape.
 */

export const BOARD_ACTOR_KINDS = ["user", "agent", "bot", "watcher", "system"] as const;
export type BoardActorKind = (typeof BOARD_ACTOR_KINDS)[number];

export interface BoardActor {
  /** Canonical actor ID, for example `user:usr_1` or `agent:chat_8f2c`. */
  id: string;
  kind: BoardActorKind;
  /** Display name of the person, bot, watcher or session. */
  name: string;
  /** Profile an agent posted under ("reviewer via <session>"). Grants nothing. */
  profile?: string;
}

export const BOARD_TASK_STATES = ["waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled"] as const;
export type BoardTaskState = (typeof BOARD_TASK_STATES)[number];

export interface BoardTaskNeed {
  id: string;
  title: string;
  state: BoardTaskState;
}

export interface BoardTask {
  state: BoardTaskState;
  /** Actor ID of the creator; ready claims prefer the owner's own tasks. */
  createdBy: string;
  /** Only this profile may claim; null is the shared pool. */
  assignedProfile: string | null;
  holder: BoardActor | null;
  /** ISO time the current claim lapses. */
  leaseUntil: string | null;
  epoch: number;
  needs: string[];
  blockedReason?: string;
  /** Free-form block kind, for example `needs_input`. */
  blockedKind?: string;
  result?: string;
  failureReason?: string;
  cancelReason?: string;
  updatedAt: string;
}

export interface BoardReaction {
  emoji: string;
  /** Actor IDs; one reaction per emoji per actor. */
  actors: string[];
}

export interface BoardMessage {
  id: string;
  channel: string;
  /** Markdown, at most 10,000 characters. Empty once deleted. */
  text: string;
  /** Thread root ID, or null for a root. */
  re: string | null;
  replyTo: string | null;
  by: BoardActor;
  labels: Record<string, string>;
  reactions: BoardReaction[];
  revision: number;
  createdAt: string;
  editedAt?: string;
  /** Tombstone: replies keep their place after a delete. */
  deletedAt?: string | null;
}

export interface BoardThreadSummary {
  root: BoardMessage;
  replyCount: number;
  latestReply: BoardMessage | null;
  lastActivityAt: string;
  task: BoardTask | null;
  unread: boolean;
}

export interface BoardThread {
  root: BoardMessage;
  replies: BoardMessage[];
  task: BoardTask | null;
  needs: BoardTaskNeed[];
}

export interface BoardChannel {
  /** Lowercase segments joined by `/`, for example `security/findings`. */
  path: string;
  unread: number;
  threadCount: number;
  lastActivityAt: string | null;
}

export interface BoardSummary {
  id: string;
  name: string;
  scope: "personal" | "organization";
}

export type BoardWatcherAction =
  | { kind: "start"; template: string; project: string }
  | { kind: "send"; session: string }
  | { kind: "routine"; routine: string };

export interface BoardWatcher {
  id: string;
  name: string;
  /** Channel or subtree (`security/`) plus read filters. */
  tail: { channel: string; label?: string; by?: string };
  action: BoardWatcherAction;
  enabled: boolean;
  maxRunsPerHour: number;
  runsThisHour: number;
  totalRuns: number;
  lastRunAt: string | null;
  /** Generic last error, never a provider message. */
  lastError: string | null;
}

export interface BoardSchedule {
  id: string;
  target: { kind: "channel"; channel: string } | { kind: "thread"; threadId: string; channel: string };
  text: string;
  by: BoardActor;
  nextRunAt: string;
  /** Repeat interval such as `1h`; absent for a one-off. */
  every?: string;
  /** Remaining posts when `--times` was given. */
  remaining?: number;
  runCount: number;
}

export const BOARD_EVENT_TYPES = [
  "message.posted", "message.edited", "message.deleted",
  "reaction.added", "reaction.removed", "labels.changed", "channel.created",
  "task.created", "task.ready", "task.claimed", "task.released", "task.completed", "task.failed",
  "task.blocked", "task.unblocked", "task.canceled", "task.reopened", "task.assigned",
  "task.needs_changed", "task.expired",
  "watcher.changed", "schedule.changed",
] as const;
export type BoardEventType = (typeof BOARD_EVENT_TYPES)[number];

export interface BoardEvent {
  /** Opaque, ordered per board. */
  cursor: string;
  type: BoardEventType;
  board: string;
  createdAt: string;
  actor: BoardActor;
  channel?: string;
  messageId?: string;
  /** Thread root the event belongs to, when it belongs to one. */
  threadId?: string;
}

export interface BoardThreadFilter {
  /** `k`, `k=v` or `k=v|w`. */
  label?: string;
  /** Actor ID. */
  author?: string;
  taskState?: BoardTaskState;
  text?: string;
}

export type BoardViewMode = "threads" | "tasks";
