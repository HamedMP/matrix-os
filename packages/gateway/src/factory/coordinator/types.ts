/**
 * Ports the coordinator (spec 2730 "Stage engine") depends on. Each is a narrow
 * interface so the integrator can bind the real board, threads, GitHub reader
 * and access checks, and tests can bind doubles. Nothing here reaches the network.
 */
import type { Context } from "hono";
import type { TaskStatus } from "@matrix-os/contracts/project-tasks";
import type { FactoryCommandName, FactoryLiveEvent, RunSource, ThreadChannel } from "@matrix-os/contracts/factory";
import type { RunRow } from "../store/repository.js";

/** The slice of a board card (spec 2699 task) the factory reads. */
export interface FactoryCard {
  id: string;
  projectId: string;
  key: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: string;
  assignee: string | null;
  revision: number;
  archived: boolean;
  chatId: string | null;
  createdAt: Date;
}

export interface FactoryCardComment {
  author: string;
  body: string;
  at: Date;
}

/** The factory's card moves (spec 2730 "Card status and the run"), each a registered automation rule. */
export type FactoryMoveRule = "start" | "ship_gate" | "rework" | "merged";

/** The board as the factory sees it: one owner, many projects. */
export interface FactoryBoardPort {
  /** The project id and task key prefix for a project slug, or null when the owner has no such project. */
  resolveProject(slug: string): Promise<{ projectId: string; taskKey: string } | null>;
  /** Claimable (backlog, todo), live cards on a project assigned to one of `assignees` or to an unretired employee holding one of `employeeRoles`, priority then age (≤ 500). */
  listAssignedCards(projectId: string, assignees: readonly string[], employeeRoles?: readonly string[]): Promise<FactoryCard[]>;
  /** A card by id; null when it is deleted or unknown. Archived cards are returned with `archived: true`. */
  getCard(taskId: string): Promise<FactoryCard | null>;
  /**
   * Factory automation move through its registered 2699 automation rule (actor
   * `factory:<id>`). The rule's from-statuses are checked in the same
   * transaction, so a person's later move wins. Null when the card is gone.
   */
  moveCard(taskId: string, rule: FactoryMoveRule, actor: string): Promise<FactoryCard | null>;
  /** Newest comments first (rework input). */
  recentComments(taskId: string, limit: number): Promise<FactoryCardComment[]>;
  /** Control Tower "New task": create a card assigned to `assignee`; idempotent on `clientRequestId`. */
  createCard?(projectId: string, input: { title: string; description: string; assignee: string; clientRequestId: string }): Promise<FactoryCard>;
}

/** Normalized board change signal (2699 task events, chat outbox events mapped to a task). */
export interface FactoryBoardSignal {
  taskId?: string;
  type: string;
}

export interface FactoryBoardEvents {
  subscribe(listener: (signal: FactoryBoardSignal) => void): { dispose(): void };
}

/** Pull request state read with the factory's GitHub read token (ship gate poll, outcome). */
export interface FactoryPullRequestState {
  state: "open" | "draft" | "closed" | "merged";
  mergedAt: string | null;
  /** Combined checks on the head commit. */
  checks: "none" | "pending" | "success" | "failure";
  /** Short failure description (names of failing checks), ≤ 8 KiB; never shown raw to clients. */
  checksSummary?: string;
}

export interface FactoryPullRequestCommit {
  authorLogin: string | null;
  committedAt: string;
}

export interface FactoryGithubReader {
  /** Logins that count as the factory (the GitHub App's bot login). */
  appLogins: readonly string[];
  pullRequest(repo: string, prNumber: number): Promise<FactoryPullRequestState | null>;
  commits(repo: string, prNumber: number): Promise<FactoryPullRequestCommit[]>;
}

/** A GitHub change on a factory PR (from the factory webhook relay), normalized by the GitHub adapter. */
export interface FactoryPrEvent {
  repo: string;
  prNumber: number;
  action: "merged" | "closed" | "reopened" | "checks_completed" | "synchronize" | "other";
}

export interface FactoryMessageOptions {
  /** `factory:<id>` for the coordinator, `employee:<id>` for agent replies. */
  author: string;
  authorName?: string | null;
  questionId?: string | null;
  /** Dedupe key; defaults to a fresh id. */
  sourceId?: string;
  /** The message this answers ("reply where it was written"). */
  replyToMessageId?: string | null;
}

export interface FactoryIncomingMessage {
  threadId?: string;
  runId?: string;
  employeeId?: string;
  channel: ThreadChannel;
  sourceId: string;
  author: string;
  authorName?: string | null;
  member: boolean;
  body: string;
  questionId?: string;
}

/**
 * What the coordinator needs from the thread service (owner C). The default
 * (`createStoreThreadsPort`) writes straight to the store; the thread service
 * replaces it to mirror messages to every channel and deliver them to agents.
 */
export interface CoordinatorThreadsPort {
  openRunThread(run: RunRow, card: FactoryCard | null): Promise<{ threadId: string }>;
  postFactoryMessage(threadId: string, body: string, options: FactoryMessageOptions): Promise<{ messageId: string } | null>;
  /** Messages from people (routes); optional: the default stores them and applies member slash commands. */
  receiveMessage?(input: FactoryIncomingMessage): Promise<{ messageId: string; duplicate: boolean }>;
}

/** The caller of a factory route, resolved from the request principal. */
export interface FactoryCaller {
  userId: string;
  actor: `user:${string}`;
  owner: boolean;
}

export interface FactoryAccessPort {
  /** Null when the request has no usable principal (401). */
  caller(c: Context): Promise<FactoryCaller | null>;
  /** Projects a member may steer; the owner gets `all`. */
  projectIds(caller: FactoryCaller): Promise<readonly string[] | "all">;
}

export interface FactoryCommandActor {
  actor: string;
  member: boolean;
  channel?: ThreadChannel;
  /** The thread message that carried the command: the confirmation replies to it, once (source `command:<id>`). */
  replyToMessageId?: string;
}

export interface FactoryCommandResult {
  run: RunRow;
  reply: string | null;
}

export interface FactoryReworkInput {
  reason: "card_moved" | "message" | "pr_comment";
  messages: ReadonlyArray<{ authorName: string; body: string; channel: ThreadChannel | "board" }>;
}

export type FactoryClaimResult =
  | { ok: true; run: RunRow }
  | { ok: false; code: "run_already_active"; run: RunRow }
  | { ok: false; code: "not_found" | "card_not_eligible" | "max_active_runs" | "revision_conflict" | "factory_unavailable" };

export type { FactoryCommandName, FactoryLiveEvent, RunSource };

/** Local test mode: the owner's development GitHub token (setup notice). The token itself never leaves this port. */
export interface FactoryDevGithubTokenPort {
  present(): boolean;
  save(token: string): Promise<void>;
}
