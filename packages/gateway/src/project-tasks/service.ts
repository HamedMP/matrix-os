/**
 * ProjectTaskService: the one owner of board behavior (spec 2699). Routes, the
 * CLI and agent tools all go through it. It resolves the project for the
 * caller's owner scope, runs the one-time legacy import, maps rows to the wire
 * contract, and publishes change signals after each commit.
 */
import { createHash, randomUUID } from "node:crypto";
import type {
  ActorRef, BoardMember, BoardSettings, CreateTaskBodySchema, TaskComment, ListTasksQuerySchema, MoveTaskBodySchema, ProjectTask, TaskActivity,
  TaskAgentStatus, TaskSession, UpdateTaskBodySchema,
} from "@matrix-os/contracts/project-tasks";
import type { z } from "zod/v4";
import type { ProjectConfig } from "../project-manager.js";
import type { OwnerScope } from "../state-ops.js";
import type { createTaskManager } from "../task-manager.js";
import { ProjectTaskCommentRepository, toTaskComment } from "./comments.js";
import { ProjectTaskError } from "./errors.js";
import { assignmentNotification, commentNotifications, type TaskNotification } from "./notifications.js";
import { mapLegacyTasks, readLegacyTasks } from "./legacy-import.js";
import type { LegacySessionResolver } from "./legacy-sessions.js";
import {
  ProjectTaskRepository, RevisionConflict, toProjectTask, toTaskActivity, type BoardRow, type TaskRow, type TaskScope,
  DEFAULT_AUTOMATION,
} from "./repository.js";
import { ChatBusyError, ChatConflictError } from "../chat/errors.js";
import { TASK_LIMITS } from "@matrix-os/contracts/project-tasks";
import type { ProjectTaskTrx } from "./database.js";
import type { ChatPort, TaskChatTransaction, TerminalPort } from "./session-ports.js";
import type { ProjectTaskSessionRepository, SessionRow } from "./sessions.js";

type ProjectResult = Promise<
  | { ok: true; project: ProjectConfig }
  | { ok: false; status: number; error: { code: string; message: string } }
>;
type ProjectLookup = {
  getProject(slug: string, ownerScope?: OwnerScope): ProjectResult;
  getProjectById?(ownerScope: OwnerScope, projectId: string): ProjectResult;
};

/** Chat events the board follows after commit. */
const CHAT_EVENT_SIGNALS: Record<string, TaskEventType> = {
  "chat.created": "task.created", "chat.updated": "task.updated", "chat.deleted": "task.deleted", "turn.accepted": "task.updated",
};
type LegacyTasks = Pick<ReturnType<typeof createTaskManager>, "listTasks">;

export type TaskEventType = "task.created" | "task.updated" | "task.moved" | "task.deleted" | "task.comment_added";
export type TaskEventPublisher = (event: { type: TaskEventType; projectSlug: string; taskId: string; revision: number }) => Promise<void>;

export interface ProjectTaskServiceOptions {
  repository: ProjectTaskRepository;
  comments: ProjectTaskCommentRepository;
  /** Who can be assigned and mentioned; the owner alone until organization sharing (stack 2). */
  members(caller: TaskCaller): Promise<BoardMember[]>;
  /** Delivery for assignment, mention and comment notifications. */
  notify?(notification: TaskNotification, ownerScope: OwnerScope): Promise<void>;
  projects: ProjectLookup;
  legacyTasks: LegacyTasks;
  /** Finds the terminal of a legacy task's session; without it imported tasks carry no terminal. */
  legacySessions?: LegacySessionResolver;
  publish: TaskEventPublisher;
  /**
   * Runs a board write behind the shared-project fence. Preparing a board
   * (creating its row, importing legacy files) is a write too, so it goes
   * through here even when a read triggered it.
   */
  admit?<T>(caller: TaskCaller, project: ProjectConfig, write: () => Promise<T>): Promise<T>;
  /** Terminals attached to tasks; without it tasks carry no sessions. */
  sessions?: ProjectTaskSessionRepository;
  /**
   * The owner's chats. Every task is a chat: creates, renames, archives and
   * deletes go through here so the chat and its task change in one
   * transaction. Without it (a board with no chat store) tasks have no chat.
   */
  chats?: ChatPort;
  /** Live agent status of attached terminals, read once per request. */
  agentStatus?: {
    terminals?: Pick<TerminalPort, "statuses"> & Partial<Pick<TerminalPort, "existingRefs">>;
  };
}

/** Tasks the first-turn catch-up moves per board read. */
const STARTED_CATCH_UP_BATCH = 50;

/** Rows the chat backfill handles per board open; the next open continues. */
export const CHAT_BACKFILL_BATCH = 500;

/** The caller resolved from the request principal; never from a body. */
export interface TaskCaller {
  ownerScope: OwnerScope;
  actor: ActorRef;
  boundProjectId?: string;
}

export interface BoardContext {
  slug: string;
  ownerScope: OwnerScope;
  project: ProjectConfig;
  scope: TaskScope;
  board: BoardRow;
}

type ListQuery = z.output<typeof ListTasksQuerySchema>;
type CreateTaskBody = z.output<typeof CreateTaskBodySchema>;
type UpdateTaskBody = z.output<typeof UpdateTaskBodySchema>;
type MoveTaskBody = z.output<typeof MoveTaskBodySchema>;

/** A board prefix from the project slug: initials of a multi-word slug, else its first letters. */
export function defaultTaskKey(slug: string): string {
  const words = slug.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const letters = words.length > 1 ? words.map((word) => word[0]).join("") : (words[0] ?? "");
  const key = (letters.length >= 2 ? letters : (words.join("") || "TASK")).replace(/^[0-9]+/, "").slice(0, 4);
  return /^[A-Z][A-Z0-9]{1,9}$/.test(key) ? key : "TASK";
}

export function payloadHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Pending "task left this board" notices, one per moved chat until its change event arrives. */
const MOVED_FROM_MAX = 500;

export class ProjectTaskService {
  private readonly movedFrom = new Map<string, string>();

  constructor(private readonly options: ProjectTaskServiceOptions) {}

  /** The caller's project, without side effects. */
  async resolve(caller: TaskCaller, slug: string): Promise<{ project: ProjectConfig; scope: TaskScope }> {
    const result = await this.options.projects.getProject(slug, caller.ownerScope);
    if (!result.ok) {
      if (result.status === 404 || result.status === 400) throw new ProjectTaskError("project_not_found");
      console.warn("[project-tasks] project lookup failed", result.error.code);
      throw new ProjectTaskError("board_unavailable");
    }
    if (caller.boundProjectId !== undefined && result.project.id !== caller.boundProjectId) {
      throw new ProjectTaskError("task_forbidden");
    }
    return { project: result.project, scope: { ownerId: caller.ownerScope.id, projectId: result.project.id } };
  }

  /** Resolve the project and its prepared board; the first open creates the board and imports legacy tasks once. */
  async open(caller: TaskCaller, slug: string): Promise<BoardContext> {
    const { project, scope } = await this.resolve(caller, slug);
    const existing = await this.options.repository.getBoard(scope);
    if (existing && existing.legacy_import_at !== null && (existing.chats_linked_at !== null || !this.linksChats(caller))) {
      return { slug, ownerScope: caller.ownerScope, project, scope, board: existing };
    }
    const prepare = async () => {
      let board = await this.options.repository.ensureBoard(scope, defaultTaskKey(slug));
      if (board.legacy_import_at === null) {
        const legacy = await readLegacyTasks(this.options.legacyTasks, slug, caller.ownerScope);
        // A failed read leaves the marker unset, so the next open retries the import.
        if (!legacy) throw new ProjectTaskError("board_unavailable");
        const imported = mapLegacyTasks(legacy);
        for (const task of imported) {
          if (task.legacySessionId) {
            task.session = await this.options.legacySessions?.({ ownerId: scope.ownerId, projectSlug: slug, sessionId: task.legacySessionId }) ?? null;
          }
        }
        await this.options.repository.importLegacy(scope, imported);
      }
      if (board.chats_linked_at === null && this.linksChats(caller)) await this.linkChats(caller, scope);
      board = await this.options.repository.ensureBoard(scope, defaultTaskKey(slug));
      return board;
    };
    const board = this.options.admit ? await this.options.admit(caller, project, prepare) : await prepare();
    return { slug, ownerScope: caller.ownerScope, project, scope, board };
  }

  /** Wire tasks for rows, with relations, terminals and live agent status loaded once per request. */
  async tasks(context: BoardContext, rows: readonly TaskRow[]): Promise<ProjectTask[]> {
    const ids = rows.map((row) => row.id);
    const [blockedBy, links] = await Promise.all([
      this.options.repository.blockedByFor(context.scope, ids),
      this.options.sessions?.listForTasks(context.scope, ids) ?? Promise.resolve({} as Record<string, SessionRow[]>),
    ]);
    const all = Object.values(links).flat();
    const chatIds = rows.flatMap((row) => (row.chat_id ? [row.chat_id] : []));
    const [statuses, unavailable] = await Promise.all([this.agentStatuses(context, chatIds, all), this.unavailableSessions(context, all)]);
    return rows.map((row) => toProjectTask(row, context.board.task_key, {
      blockedBy: blockedBy[row.id] ?? [],
      chatStatus: row.chat_id ? statuses[row.chat_id] ?? "idle" : "idle",
      sessions: (links[row.id] ?? []).map((link) => toTaskSession(link, statuses[link.session_ref] ?? "idle", unavailable.has(link.session_ref))),
    }));
  }

  /** Terminal links whose tab closed. A source that fails or is not wired proves nothing, so its links stay available. */
  async unavailableSessions(context: BoardContext, links: readonly SessionRow[]): Promise<Set<string>> {
    const existingTabs = this.options.agentStatus?.terminals?.existingRefs;
    if (!existingTabs || links.length === 0) return new Set();
    try {
      const live = new Set(await existingTabs(context.project.id, links.map((link) => link.session_ref)));
      return new Set(links.map((link) => link.session_ref).filter((ref) => !live.has(ref)));
    } catch (error: unknown) {
      console.warn("[project-tasks] terminal liveness unavailable", error instanceof Error ? error.name : typeof error);
      return new Set();
    }
  }

  /** Agent status per chat id and terminal ref; a status source that fails reads as idle rather than failing the board. */
  async agentStatuses(context: BoardContext, chatIds: readonly string[], links: readonly SessionRow[]): Promise<Record<string, TaskAgentStatus>> {
    const read = async (source: string, run: () => Promise<Record<string, TaskAgentStatus>>) => {
      try {
        return await run();
      } catch (error: unknown) {
        console.warn("[project-tasks] agent status unavailable", source, error instanceof Error ? error.name : typeof error);
        return {};
      }
    };
    const chats = this.options.chats;
    const terminals = this.options.agentStatus?.terminals;
    const [fromChats, fromTerminals] = await Promise.all([
      chats && chatIds.length > 0 ? read("chat", () => chats.statuses(context.ownerScope, chatIds)) : {},
      terminals && links.length > 0 ? read("terminal", () => terminals.statuses()) : {},
    ]);
    return { ...fromTerminals, ...fromChats };
  }

  /** Whether this caller's chats get tasks (personal owners; organizations come with sharing). */
  private linksChats(caller: TaskCaller): boolean {
    return this.options.chats !== undefined && caller.ownerScope.type === "user";
  }

  /**
   * Backfill, bounded per open and safe to re-run: project chats without a task
   * become tasks in Done, and tasks without a chat (file imports) get an empty
   * chat. The board is marked linked once a pass finds less than a full batch.
   */
  private async linkChats(caller: TaskCaller, scope: TaskScope): Promise<void> {
    const chats = this.options.chats!;
    const repository = this.options.repository;
    const unlinked = await repository.unlinkedChats(scope, CHAT_BACKFILL_BATCH);
    for (const chat of unlinked) {
      try {
        await repository.db.transaction().execute((trx) => repository.insertBackfilledInside(trx, scope, chat));
      } catch (error: unknown) {
        // A full board stops the backfill; existing tasks stay usable so space can be freed, and a later open continues.
        if (error instanceof ProjectTaskError && error.code === "task_limit_reached") {
          console.warn("[project-tasks] chat backfill paused at the task limit");
          return;
        }
        throw error;
      }
    }
    const chatless = await repository.chatlessTasks(scope, CHAT_BACKFILL_BATCH - unlinked.length);
    for (const row of chatless) {
      try {
        // The chat hook links the task, and archives the new chat when the task is archived, in the create transaction.
        await chats.create(caller.ownerScope, {
          clientRequestId: `req_link_${row.id.slice(5)}`, title: row.title.slice(0, TASK_LIMITS.chatTitle),
          projectId: scope.projectId, ticket: { linkTaskId: row.id },
        });
      } catch (error: unknown) {
        // The board still opens; the next open retries this task.
        console.warn("[project-tasks] chat backfill failed", error instanceof Error ? error.name : typeof error);
        return;
      }
    }
    if (unlinked.length + chatless.length < CHAT_BACKFILL_BATCH) await repository.markChatsLinked(scope);
  }

  async task(context: BoardContext, row: TaskRow): Promise<ProjectTask> {
    return (await this.tasks(context, [row]))[0]!;
  }

  /**
   * Durable side of the first-turn move: a Backlog or To do task whose chat
   * already ran moves to In progress when its board is read, in case the
   * after-commit move was lost (gateway stopped, or the observer failed).
   */
  private async catchUpStarted(caller: TaskCaller, context: BoardContext): Promise<void> {
    const sessions = this.options.sessions;
    if (!sessions || !this.linksChats(caller)) return;
    if (!(context.board.automation.startMovesToInProgress ?? DEFAULT_AUTOMATION.startMovesToInProgress)) return;
    const waiting = await this.options.repository.startedButWaiting(context.scope, STARTED_CATCH_UP_BATCH);
    if (waiting.length === 0) return;
    const moved: TaskRow[] = [];
    const move = async () => {
      for (const taskId of waiting) {
        const row = await sessions.advance(context.scope, taskId, ["backlog", "todo"], "in_progress");
        if (row) moved.push(row);
      }
    };
    try {
      await (this.options.admit ? this.options.admit(caller, context.project, move) : move());
    } catch (error: unknown) {
      // A fenced or failed catch-up never fails the read; the next read retries.
      console.warn("[project-tasks] first-turn catch-up skipped", error instanceof Error ? error.name : typeof error);
    }
    // Committed moves reach every open board, including those that did not read.
    for (const row of moved) await this.signal("task.updated", context, toProjectTask(row, context.board.task_key));
  }

  async listTasks(caller: TaskCaller, slug: string, query: ListQuery): Promise<{ tasks: ProjectTask[]; nextCursor: string | null }> {
    const context = await this.open(caller, slug);
    if (!query.cursor) await this.catchUpStarted(caller, context);
    const { rows, nextCursor } = await this.options.repository.listTasks(context.scope, query);
    return { tasks: await this.tasks(context, rows), nextCursor };
  }

  async getTask(caller: TaskCaller, slug: string, taskId: string): Promise<ProjectTask> {
    const context = await this.open(caller, slug);
    return this.task(context, await this.requireRow(context, taskId));
  }

  /**
   * A board create is a chat create carrying the task's fields: the chat
   * repository inserts the task in the same transaction, and the task's chat
   * starts on its first message. Retries with the same id return the same pair.
   */
  async createTask(caller: TaskCaller, slug: string, body: CreateTaskBody): Promise<{ task: ProjectTask; created: boolean }> {
    const context = await this.open(caller, slug);
    const { clientRequestId, ...input } = body;
    const { row, created } = this.linksChats(caller)
      ? await this.createTaskChat(caller, context, clientRequestId, input)
      : await this.options.repository.createTask(context.scope, {
        ...input, id: `task_${randomUUID()}`, clientRequestId, payloadHash: payloadHash(input),
      }, caller.actor);
    const task = await this.task(context, row);
    if (created) {
      await this.signal("task.created", context, task);
      await this.deliver(caller, assignmentNotification({ ...this.about(context, task), actor: caller.actor, assignee: task.assignee }));
    }
    return { task, created };
  }

  private async createTaskChat(
    caller: TaskCaller, context: BoardContext, clientRequestId: string, input: Omit<CreateTaskBody, "clientRequestId">,
  ): Promise<{ row: TaskRow; created: boolean }> {
    const repository = this.options.repository;
    const hash = payloadHash(input);
    // The chat, its task and this request's record commit in one transaction (the chat hook), so a retry finds all or nothing.
    const recorded = await repository.findCreate(context.scope, clientRequestId, hash);
    if (recorded?.taskId) {
      const existing = await repository.getTask(context.scope, recorded.taskId);
      if (!existing) throw new ProjectTaskError("task_not_found");
      return { row: existing, created: false };
    }
    const { title, ...fields } = input;
    // This request's own task id: when an overlapping request with the same id commits first,
    // the chat create returns its chat, and the committed record names its task, not this one.
    const taskId = `task_${randomUUID()}`;
    const chat = await this.options.chats!.create(caller.ownerScope, {
      clientRequestId, title, projectId: context.project.id,
      ticket: { ...fields, status: fields.status ?? "backlog", actor: caller.actor, operation: { clientRequestId, payloadHash: hash, taskId } },
    });
    // Recheck the committed record: a different payload under the same id is refused here too.
    await repository.findCreate(context.scope, clientRequestId, hash);
    const row = await repository.findByChat(repository.db, context.scope.ownerId, chat.id);
    if (!row || row.project_id !== context.scope.projectId) throw new ProjectTaskError("board_unavailable");
    return { row, created: row.id === taskId };
  }

  /** Board writes that change the chat too run in one transaction with it; others are board-only. */
  private async withChat<T>(row: TaskRow, run: (trx: ProjectTaskTrx | null, chat: TaskChatTransaction | null) => Promise<T>): Promise<T> {
    if (!row.chat_id || !this.options.chats) return run(null, null);
    try {
      // Chat, then board, then task: the order chat-side writes take (the chat hook locks the
      // board before the task), and board-only writes take board then task, so none deadlock.
      return await this.options.chats.transaction(async (tx) => {
        await tx.lock({ type: "user", id: row.owner_id }, row.chat_id!);
        await this.options.repository.lockBoardInside(tx.board, { ownerId: row.owner_id, projectId: row.project_id });
        return run(tx.board, tx);
      });
    } catch (error: unknown) {
      if (error instanceof ChatBusyError) throw new ProjectTaskError("task_agent_working");
      if (error instanceof ChatConflictError) throw new ProjectTaskError("task_revision_conflict");
      throw error;
    }
  }

  async updateTask(caller: TaskCaller, slug: string, taskId: string, body: UpdateTaskBody): Promise<ProjectTask> {
    const context = await this.open(caller, slug);
    const { baseRevision, ...patch } = body;
    let row: TaskRow;
    let before: TaskRow | undefined;
    try {
      before = patch.assignee !== undefined || patch.title !== undefined ? await this.options.repository.getTask(context.scope, taskId) : undefined;
      row = before && patch.title !== undefined
        ? await this.withChat(before, async (trx, chat) => {
          if (!trx || !chat) return this.options.repository.updateTask(context.scope, taskId, baseRevision, patch, caller.actor);
          // The task keeps its copy of the title; renaming the chat in the same transaction keeps them one value.
          const updated = await this.options.repository.updateTaskInside(trx, context.scope, taskId, baseRevision, patch, caller.actor);
          await chat.rename(context.ownerScope, before!.chat_id!, updated.title);
          return updated;
        })
        : await this.options.repository.updateTask(context.scope, taskId, baseRevision, patch, caller.actor);
    } catch (error: unknown) {
      if (error instanceof RevisionConflict) throw new ProjectTaskError("task_revision_conflict", await this.task(context, error.current));
      throw error;
    }
    const task = await this.task(context, row);
    await this.signal("task.updated", context, task);
    if (before && before.assignee !== task.assignee) {
      await this.deliver(caller, assignmentNotification({ ...this.about(context, task), actor: caller.actor, assignee: task.assignee }));
    }
    return task;
  }

  /** The live task of an owner's chat, with its project; null for a chat without one. */
  async forChat(ownerScope: OwnerScope, chatId: string): Promise<{ row: TaskRow; scope: TaskScope; slug: string } | null> {
    if (ownerScope.type !== "user" || !this.options.projects.getProjectById) return null;
    const row = await this.options.repository.findByChatAny(ownerScope.id, chatId);
    if (!row || row.deleted_at !== null) return null;
    const lookup = await this.options.projects.getProjectById(ownerScope, row.project_id);
    if (!lookup.ok) return null;
    return { row, scope: { ownerId: ownerScope.id, projectId: row.project_id }, slug: lookup.project.slug };
  }

  /** An installed Electron app linking the session it started (see legacy-client.ts). */
  async linkLegacySession(caller: TaskCaller, slug: string, taskId: string, sessionId: string, started: boolean): Promise<ProjectTask> {
    // Attaching terminals is the owner's alone, on this path too.
    if (caller.actor.startsWith("agent:")) throw new ProjectTaskError("task_forbidden");
    const { sessions, legacySessions } = this.options;
    if (!sessions || !legacySessions) throw new ProjectTaskError("board_unavailable");
    const context = await this.open(caller, slug);
    await this.requireRow(context, taskId);
    const link = await legacySessions({ ownerId: context.scope.ownerId, projectSlug: slug, sessionId });
    if (!link) throw new ProjectTaskError("task_session_not_found");
    const input = { ref: link.ref, kind: "terminal" as const, title: link.title, ...(link.harness ? { harness: link.harness } : {}) };
    // The app stops its session when this request fails, so a failed status change must not leave the link saved.
    if (started) await sessions.linkAndAdvance(context.scope, taskId, input, caller.actor, "session_attached", ["backlog", "todo"], "in_progress");
    else await sessions.link(context.scope, taskId, input, caller.actor, "session_attached");
    const task = await this.task(context, await this.requireRow(context, taskId));
    await this.signal("task.updated", context, task);
    return task;
  }

  async moveTask(caller: TaskCaller, slug: string, taskId: string, body: MoveTaskBody): Promise<ProjectTask> {
    const context = await this.open(caller, slug);
    if ((body.status === "done" || body.status === "canceled") && body.force !== true) await this.assertNoAgentWorking(context, taskId);
    const { row } = await this.options.repository.moveTask(context.scope, taskId, body, caller.actor);
    const task = await this.task(context, row);
    await this.signal("task.moved", context, task);
    return task;
  }

  async setArchived(caller: TaskCaller, slug: string, taskId: string, archived: boolean): Promise<ProjectTask> {
    const context = await this.open(caller, slug);
    const current = await this.requireRow(context, taskId);
    const { row, changed } = await this.withChat(current, async (trx, chat) => {
      if (!trx || !chat) return this.options.repository.setArchived(context.scope, taskId, archived, caller.actor);
      const result = await this.options.repository.setArchivedInside(trx, context.scope, taskId, archived, caller.actor);
      // A restore brings a chat that left the project back into it; otherwise the chat hook
      // would see a detached chat and archive the task again in this same transaction.
      await chat.setArchived(context.ownerScope, current.chat_id!, archived, archived ? undefined : current.project_id);
      // Answer with the row as committed: the chat hook may have written it after us.
      const settled = await this.options.repository.findByChat(trx, current.owner_id, current.chat_id!);
      return { row: settled ?? result.row, changed: result.changed };
    });
    const task = await this.task(context, row);
    if (changed) await this.signal("task.updated", context, task);
    return task;
  }

  async deleteTask(caller: TaskCaller, slug: string, taskId: string): Promise<void> {
    const context = await this.open(caller, slug);
    const current = await this.requireRow(context, taskId);
    // A task delete is a soft delete: its chat and messages stay, taken out of the project as an
    // ordinary chat (every project chat is a task). Deleting the chat itself deletes its task.
    const row = await this.withChat(current, async (trx, chat) => {
      if (!trx || !chat) return this.options.repository.deleteTask(context.scope, taskId, caller.actor);
      const deleted = await this.options.repository.deleteTaskInside(trx, context.scope, taskId, caller.actor);
      // The task is already deleted, so the chat hook finds no live task to archive here.
      await chat.detach(context.ownerScope, current.chat_id!);
      return deleted;
    });
    await this.signal("task.deleted", context, toProjectTask(row, context.board.task_key));
  }

  /**
   * A chat change committed elsewhere (the Chat app, CLI, an agent). Boards get
   * a change signal, and the first turn on a Backlog or To do task's chat moves
   * the card to In progress. Runs after commit and never fails the chat write.
   */
  /** Called by the chat hook inside a move; the old board is told after commit. Bounded, oldest dropped. */
  noteMoved(ownerId: string, chatId: string, fromProjectId: string): void {
    const key = `${ownerId}\u0000${chatId}`;
    this.movedFrom.delete(key);
    this.movedFrom.set(key, fromProjectId);
    while (this.movedFrom.size > MOVED_FROM_MAX) this.movedFrom.delete(this.movedFrom.keys().next().value!);
  }

  async chatChanged(ownerScope: OwnerScope, chatId: string, eventType: string): Promise<void> {
    const signal = CHAT_EVENT_SIGNALS[eventType];
    if (!signal || ownerScope.type !== "user" || !this.options.projects.getProjectById) return;
    const movedKey = `${ownerScope.id}\u0000${chatId}`;
    const fromProjectId = this.movedFrom.get(movedKey);
    this.movedFrom.delete(movedKey);
    let row = await this.options.repository.findByChatAny(ownerScope.id, chatId);
    if (!row) return;
    const lookup = await this.options.projects.getProjectById(ownerScope, row.project_id);
    if (!lookup.ok) return;
    const scope: TaskScope = { ownerId: ownerScope.id, projectId: row.project_id };
    if (eventType === "turn.accepted" && row.deleted_at === null && (row.status === "backlog" || row.status === "todo") && this.options.sessions) {
      const board = await this.options.repository.getBoard(scope);
      if (board && (board.automation.startMovesToInProgress ?? DEFAULT_AUTOMATION.startMovesToInProgress)) {
        // Only the first start moves the card: a later turn keeps a person's move back to Backlog or To do.
        row = await this.options.sessions.advance(scope, row.id, ["backlog", "todo"], "in_progress", { once: true }) ?? row;
      }
    }
    if (fromProjectId && fromProjectId !== row.project_id) {
      // The card left the old board: subscribers there drop it.
      const from = await this.options.projects.getProjectById(ownerScope, fromProjectId);
      if (from.ok) {
        try {
          await this.options.publish({ type: "task.deleted", projectSlug: from.project.slug, taskId: row.id, revision: Number(row.revision) });
        } catch (error: unknown) {
          console.warn("[project-tasks] change signal failed", error instanceof Error ? error.name : typeof error);
        }
      }
    }
    try {
      await this.options.publish({ type: row.deleted_at === null ? signal : "task.deleted", projectSlug: lookup.project.slug, taskId: row.id, revision: Number(row.revision) });
    } catch (error: unknown) {
      console.warn("[project-tasks] change signal failed", error instanceof Error ? error.name : typeof error);
    }
  }

  async listActivity(caller: TaskCaller, slug: string, taskId: string, after: number, limit: number): Promise<{ activity: TaskActivity[]; nextCursor: string | null }> {
    const context = await this.open(caller, slug);
    await this.requireRow(context, taskId);
    const { rows, nextCursor } = await this.options.repository.listActivity(context.scope, taskId, after, limit);
    return { activity: rows.map(toTaskActivity), nextCursor };
  }

  async listComments(caller: TaskCaller, slug: string, taskId: string, cursor: string | undefined, limit: number): Promise<{ comments: TaskComment[]; nextCursor: string | null }> {
    const context = await this.open(caller, slug);
    await this.requireRow(context, taskId);
    const { rows, nextCursor } = await this.options.comments.list(context.scope, taskId, cursor, limit);
    return { comments: rows.map(toTaskComment), nextCursor };
  }

  async addComment(caller: TaskCaller, slug: string, taskId: string, body: string): Promise<TaskComment> {
    const context = await this.open(caller, slug);
    const comment = toTaskComment(await this.options.comments.add(context.scope, taskId, caller.actor, body));
    const task = await this.task(context, await this.requireRow(context, taskId));
    await this.signal("task.comment_added", context, task);
    await this.deliver(caller, commentNotifications({
      ...this.about(context, task), commentId: comment.id, author: caller.actor, body: comment.body,
      assignee: task.assignee, createdBy: task.createdBy, members: await this.options.members(caller),
    }));
    return comment;
  }

  async editComment(caller: TaskCaller, slug: string, taskId: string, commentId: string, body: string): Promise<TaskComment> {
    const context = await this.open(caller, slug);
    const comment = toTaskComment(await this.options.comments.edit(context.scope, taskId, commentId, caller.actor, body));
    await this.signal("task.comment_added", context, await this.task(context, await this.requireRow(context, taskId)));
    return comment;
  }

  async deleteComment(caller: TaskCaller, slug: string, taskId: string, commentId: string): Promise<void> {
    const context = await this.open(caller, slug);
    await this.options.comments.remove(context.scope, taskId, commentId, caller.actor);
    await this.signal("task.updated", context, await this.task(context, await this.requireRow(context, taskId)));
  }

  async listMembers(caller: TaskCaller, slug: string): Promise<BoardMember[]> {
    await this.open(caller, slug);
    return this.options.members(caller);
  }

  async getSettings(caller: TaskCaller, slug: string): Promise<BoardSettings> {
    return this.settings(await this.open(caller, slug));
  }

  async updateSettings(caller: TaskCaller, slug: string, patch: { taskKey?: string; automation?: Partial<BoardSettings["automation"]> }): Promise<BoardSettings> {
    const context = await this.open(caller, slug);
    const board = await this.options.repository.updateBoard(context.scope, patch);
    return this.settings({ ...context, board });
  }

  private settings(context: BoardContext): BoardSettings {
    return {
      projectId: context.scope.projectId,
      taskKey: context.board.task_key,
      linearConnected: false,
      automation: { ...context.board.automation },
    };
  }

  /** Closing guard: a task whose chat or terminal agent is still working closes only with `force`. Closing never removes either. */
  private async assertNoAgentWorking(context: BoardContext, taskId: string): Promise<void> {
    const row = await this.requireRow(context, taskId);
    const links = (await this.options.sessions?.listForTasks(context.scope, [taskId]))?.[taskId] ?? [];
    const chatIds = row.chat_id ? [row.chat_id] : [];
    if (links.length === 0 && chatIds.length === 0) return;
    const statuses = await this.agentStatuses(context, chatIds, links);
    if ([...chatIds, ...links.map((link) => link.session_ref)].some((ref) => statuses[ref] === "working")) throw new ProjectTaskError("task_agent_working");
  }

  async requireRow(context: BoardContext, taskId: string): Promise<TaskRow> {
    const row = await this.options.repository.getTask(context.scope, taskId);
    if (!row) throw new ProjectTaskError("task_not_found");
    return row;
  }

  private about(context: BoardContext, task: ProjectTask) {
    return { taskId: task.id, taskKey: task.key, taskTitle: task.title, projectSlug: context.slug };
  }

  /** Notifications go out after commit and never fail the request. */
  private async deliver(caller: TaskCaller, notifications: readonly TaskNotification[]): Promise<void> {
    if (!this.options.notify) return;
    for (const notification of notifications) {
      try {
        await this.options.notify(notification, caller.ownerScope);
      } catch (error: unknown) {
        console.warn("[project-tasks] notification failed", error instanceof Error ? error.name : typeof error);
      }
    }
  }

  /** Change signals go out after commit; a failed publish never undoes the write. */
  async signal(type: TaskEventType, context: BoardContext, task: ProjectTask): Promise<void> {
    try {
      await this.options.publish({ type, projectSlug: context.slug, taskId: task.id, revision: task.revision });
    } catch (error: unknown) {
      console.warn("[project-tasks] change signal failed", error instanceof Error ? error.name : typeof error);
    }
  }
}

export function toTaskSession(link: SessionRow, agentStatus: TaskAgentStatus, unavailable = false): TaskSession {
  return {
    ref: link.session_ref, kind: link.kind as TaskSession["kind"], title: link.title, role: link.role as TaskSession["role"],
    agentStatus: unavailable ? "idle" : agentStatus, ...(link.harness ? { harness: link.harness } : {}),
    ...(unavailable ? { unavailable: true } : {}),
  };
}
