/**
 * The subsystems "Start work" reaches (spec 2699 sections 3 and 4), as small
 * ports injected into the board. The gateway wiring implements them over the
 * worktree manager, project manager, canonical chat service, terminal runtime
 * and `gh`; tests use fakes. Every port is resolved when the board is built.
 */
import type { CanonicalChatModelSelection } from "@matrix-os/contracts";
import type { TaskAgentStatus, TaskPullRequest } from "@matrix-os/contracts/project-tasks";
import type { ProjectConfig } from "../project-manager.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { OwnerScope } from "../state-ops.js";
import type { ProjectTaskTrx } from "./database.js";

export interface TaskWorktree {
  id: string;
  /** Absolute checkout path. */
  path: string;
  branch: string;
}

export interface WorktreePort {
  /** Create the worktree for a branch (creating the branch from `baseRef`), or return the existing one. */
  ensure(input: { projectSlug: string; ownerScope: OwnerScope; branch: string; baseRef?: string }): Promise<TaskWorktree>;
  get(input: { projectSlug: string; ownerScope: OwnerScope; worktreeId: string }): Promise<TaskWorktree | null>;
}

export interface ProjectRootPort {
  /** The project's own folder, and whether it is a git repository; null when it is not usable. */
  resolve(project: ProjectConfig, ownerScope: OwnerScope): Promise<{ path: string; git: boolean } | null>;
}

export interface GitSummary {
  branch: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  changedFiles: number;
}

export interface GitPort {
  /** Working-tree state and divergence from `defaultBranch`, with command timeouts. */
  summary(input: { cwd: string; defaultBranch: string }): Promise<GitSummary>;
  /** The default branch seen from `cwd`: the remote's (`origin/HEAD`), else one that exists locally; null when there is none. */
  defaultBranch(cwd: string): Promise<string | null>;
}

/** Chat writes made inside a board transaction; the chat hook sees each one in the same transaction. */
export interface TaskChatTransaction {
  /** The owner database transaction both stores share. */
  board: ProjectTaskTrx;
  /** Lock the chat row; paired writes take it before touching the task. */
  lock(ownerScope: OwnerScope, chatId: string): Promise<void>;
  rename(ownerScope: OwnerScope, chatId: string, title: string): Promise<void>;
  /**
   * Archive or restore the chat. A restore with `projectId` also brings a chat that left
   * its project back into it, so the chat hook does not archive the restored task again.
   */
  setArchived(ownerScope: OwnerScope, chatId: string, archived: boolean, projectId?: string): Promise<void>;
  /** Take the chat out of its project; it stays, with its messages, as an ordinary chat. */
  detach(ownerScope: OwnerScope, chatId: string): Promise<void>;
}

export interface ChatPort {
  /**
   * Create a project chat with its task seed. The chat repository inserts the
   * task in the same transaction (see task-chats.ts); retries with the same
   * `clientRequestId` return the same chat.
   */
  create(ownerScope: OwnerScope, input: { clientRequestId: string; title: string; projectId: string; ticket: unknown }): Promise<{ id: string; revision: number }>;
  /** Run board writes and chat writes in one transaction; chat events go out after it commits. */
  transaction<T>(run: (tx: TaskChatTransaction) => Promise<T>): Promise<T>;
  /** Make a worktree the chat's default root, so turns without one (the composer) run in it. */
  bindWorktree(ownerScope: OwnerScope, chatId: string, input: { projectId: string; worktreeId: string }): Promise<void>;
  /** Remove the chat's default worktree, so turns without a root run in the project folder. */
  clearWorktree(ownerScope: OwnerScope, chatId: string): Promise<void>;
  /** The chat's current revision, or null when the owner has no such chat. */
  revision(ownerScope: OwnerScope, chatId: string): Promise<number | null>;
  /**
   * Admit the chat's first turn; idempotent on `clientRequestId`. It names no root, so it runs where
   * the chat's later turns run: the saved worktree when the Provider supports worktrees, else the project.
   */
  admitFirstTurn(input: {
    principal: RequestPrincipal;
    ownerScope: OwnerScope;
    chatId: string;
    baseRevision: number;
    clientRequestId: string;
    text: string;
    selection: CanonicalChatModelSelection;
  }): Promise<void>;
  /** Agent status from each chat's latest run, one query for all ids. */
  statuses(ownerScope: OwnerScope, chatIds: readonly string[]): Promise<Record<string, TaskAgentStatus>>;
}

export interface ProjectTerminalTab {
  workspaceId: string;
  tabId: string;
  name: string;
}

export interface TerminalPort {
  /** The project's terminal workspace. */
  ensureWorkspace(projectId: string): Promise<{ workspaceId: string }>;
  /**
   * Create a tab, or return the existing one with the same `tabId`. The tab's
   * environment gets `MATRIX_TASK_ID`, `MATRIX_PROJECT_ID` and the tab's signed
   * `MATRIX_TASK_SESSION_TOKEN`.
   */
  createTab(input: {
    workspaceId: string;
    tabId: string;
    name: string;
    cwd: string;
    env: { MATRIX_TASK_ID: string; MATRIX_PROJECT_ID: string };
    harness?: string;
  }): Promise<{ tabId: string }>;
  listForProject(projectId: string): Promise<ProjectTerminalTab[]>;
  /**
   * Refs (`term.<workspaceId>.<tabId>`) of tabs the project's workspaces still
   * hold, in any status. With `refs`, only those of `refs` that still exist.
   */
  existingRefs(projectId: string, refs?: readonly string[]): Promise<string[]>;
  /** Agent status of every live tab, keyed by `term.<workspaceId>.<tabId>`. */
  statuses(): Promise<Record<string, TaskAgentStatus>>;
}

export type PullRequestLookup = { status: "ok"; pullRequest: TaskPullRequest | null } | { status: "unavailable" };

export interface PullRequestPort {
  find(input: { cwd: string; branch: string }): Promise<PullRequestLookup>;
  /** Push the branch and open a pull request for it; returns the new (or already open) pull request. */
  open(input: { cwd: string; branch: string; baseBranch: string; title: string; body: string; draft: boolean }): Promise<PullRequestLookup>;
}

export interface TaskSessionPorts {
  worktrees: WorktreePort;
  projectRoot: ProjectRootPort;
  git: GitPort;
  chats: ChatPort;
  terminals: TerminalPort;
  pullRequests: PullRequestPort;
}

/** A port could not do its work right now; the route answers `task_session_unavailable`. */
export class TaskPortUnavailableError extends Error {
  constructor(readonly port: keyof TaskSessionPorts, readonly reason: string) {
    super(`${port}: ${reason}`);
    this.name = "TaskPortUnavailableError";
  }
}
