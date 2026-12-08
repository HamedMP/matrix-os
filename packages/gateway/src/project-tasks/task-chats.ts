/**
 * Every task is a chat (spec 2699 amendment). The chat repository calls this
 * hook inside each project chat write, so a chat and its task commit together:
 * a new project chat gets a task, a renamed or archived chat renames or
 * archives its task, a chat moved between projects moves its task, and a
 * deleted chat soft-deletes its task. Boards hear about these changes from the
 * chat outbox after commit. Organization-owned chats get tasks with
 * organization sharing (stack 2).
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { z } from "zod/v4";
import {
  ActorRefSchema, IsoDateTimeSchema, TaskDescriptionSchema, TaskIdSchema, TaskLabelSchema, TaskPrioritySchema, TaskStatusSchema,
  TASK_LIMITS, type ActorRef,
} from "@matrix-os/contracts/project-tasks";
import type { CanonicalOwnerScope } from "@matrix-os/contracts";
import type { ProjectChatExecutor, ProjectChatHook, ProjectChatSnapshot } from "../chat/project-chat-hook.js";
import type { ProjectConfig } from "../project-manager.js";
import type { OwnerScope } from "../state-ops.js";
import type { ProjectTaskTrx } from "./database.js";
import { ProjectTaskError } from "./errors.js";
import { backfillStatus, type ProjectTaskRepository, type TaskRow, type TaskScope } from "./repository.js";
import { defaultTaskKey } from "./service.js";

/** What a board create (or the backfill) hands the chat create; plain chats pass none. */
export const TicketSeedSchema = z.object({
  description: TaskDescriptionSchema.optional(),
  status: TaskStatusSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  assignee: ActorRefSchema.nullable().optional(),
  labels: z.array(TaskLabelSchema).max(TASK_LIMITS.labels).optional(),
  parentTaskId: TaskIdSchema.nullable().optional(),
  dueAt: IsoDateTimeSchema.nullable().optional(),
  afterTaskId: TaskIdSchema.optional(),
  actor: ActorRefSchema.optional(),
  /** Backfill: link this existing task, which has no chat yet, instead of inserting one. */
  linkTaskId: TaskIdSchema.optional(),
  /** Board create: its request id and payload hash, recorded with the new task. */
  operation: z.object({
    clientRequestId: z.string().regex(/^req_[A-Za-z0-9_-]{1,128}$/),
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    /** The id this request gives its task, so it can tell its own create from an overlapping one. */
    taskId: TaskIdSchema.optional(),
  }).strict().optional(),
}).strict();
export type TicketSeed = z.output<typeof TicketSeedSchema>;

/**
 * A chat started directly (Chat app, CLI, agent tool) lands in To do while it
 * has no turns; its first accepted turn moves it to In progress (see
 * `ProjectTaskService.chatChanged`). Refines the user's "new chats are In
 * progress" choice; set this to "in_progress" to revert.
 */
export const DIRECT_CHAT_STATUS = "todo" as const;
const CHAT_ACTOR: ActorRef = "system:chat";

export interface ProjectChatHookOptions {
  repository: ProjectTaskRepository;
  /** A chat's task is moving to another project; the old board hears about it after commit. */
  moved?(ownerId: string, chatId: string, fromProjectId: string): void;
  projects: {
    getProjectById(ownerScope: OwnerScope, projectId: string): Promise<
      | { ok: true; project: ProjectConfig }
      | { ok: false; status: number; error: { code: string; message: string } }
    >;
  };
}

/** Chat titles may be longer than task titles; the task keeps a bounded copy. */
function boundedTitle(title: string): string {
  const trimmed = title.trim() || "Untitled chat";
  return trimmed.length <= TASK_LIMITS.title ? trimmed : `${trimmed.slice(0, TASK_LIMITS.title - 1)}…`;
}

function board(trx: ProjectChatExecutor): ProjectTaskTrx {
  // One owner database: the chat transaction is the board's transaction.
  return trx as unknown as ProjectTaskTrx;
}

export function createProjectChatHook(options: ProjectChatHookOptions): ProjectChatHook {
  const { repository } = options;

  /** The chat's project, or null when it no longer exists for this owner. */
  async function project(owner: CanonicalOwnerScope, projectId: string): Promise<ProjectConfig | null> {
    const ownerScope: OwnerScope = { type: owner.type === "organization" ? "org" : "user", id: owner.ownerId };
    const result = await options.projects.getProjectById(ownerScope, projectId);
    if (result.ok) return result.project;
    if (result.status === 404 || result.status === 400) return null;
    console.warn("[project-tasks] project lookup for a chat failed", result.error.code);
    throw new ProjectTaskError("board_unavailable");
  }

  async function insert(trx: ProjectTaskTrx, ownerId: string, chat: ProjectChatSnapshot, config: ProjectConfig, seed: TicketSeed): Promise<void> {
    const scope: TaskScope = { ownerId, projectId: config.id };
    await repository.ensureBoardInside(trx, scope, defaultTaskKey(config.slug));
    if (seed.linkTaskId) {
      const linked = await repository.linkChatInside(trx, scope, seed.linkTaskId, chat.id);
      // The task was deleted or linked since the backfill listed it: no chat without its task.
      if (!linked) throw new ProjectTaskError("task_not_found");
      // The link locked the task row, so its title and archived state are the committed ones. The
      // caller read them before this transaction: a board rename or archive that landed since then
      // is copied onto the new chat here, so the pair can never disagree.
      const title = linked.title.slice(0, TASK_LIMITS.chatTitle);
      const lifecycle = linked.archived_at ? "archived" : chat.lifecycle;
      if (title !== chat.title || lifecycle !== chat.lifecycle) {
        await sql`UPDATE chats SET title = ${title}, lifecycle = ${lifecycle}
          WHERE id = ${chat.id} AND owner_type = 'personal' AND owner_id = ${ownerId}`.execute(trx);
      }
      return;
    }
    const taskId = seed.operation?.taskId ?? `task_${randomUUID()}`;
    await repository.insertTaskInside(trx, scope, {
      id: taskId, chatId: chat.id, title: boundedTitle(chat.title), archived: chat.lifecycle === "archived",
      status: seed.status ?? DIRECT_CHAT_STATUS,
      ...(seed.description !== undefined ? { description: seed.description } : {}),
      ...(seed.priority !== undefined ? { priority: seed.priority } : {}),
      ...(seed.assignee !== undefined ? { assignee: seed.assignee } : {}),
      ...(seed.labels !== undefined ? { labels: seed.labels } : {}),
      ...(seed.parentTaskId !== undefined ? { parentTaskId: seed.parentTaskId } : {}),
      ...(seed.dueAt !== undefined ? { dueAt: seed.dueAt } : {}),
      ...(seed.afterTaskId !== undefined ? { afterTaskId: seed.afterTaskId } : {}),
    }, seed.actor ?? CHAT_ACTOR);
    // A board create records its request id with the task, in the same transaction as the chat and task.
    if (seed.operation) {
      await repository.recordCreateInside(trx, scope, { clientRequestId: seed.operation.clientRequestId, payloadHash: seed.operation.payloadHash }, taskId);
    }
  }

  /**
   * The chat's live task, locked board first and then task: the order person
   * moves and automation take, so a chat write never waits on them in reverse.
   */
  async function lockedTask(db: ProjectTaskTrx, ownerId: string, chatId: string, destination?: ProjectConfig): Promise<TaskRow | undefined> {
    const seen = await repository.findByChat(db, ownerId, chatId);
    if (!seen) return undefined;
    // A move needs both boards. Take them in one stable order (by project id), so two chats
    // moved in opposite directions never hold one board each while waiting for the other.
    const boards = new Set([seen.project_id]);
    if (destination && destination.id !== seen.project_id) {
      // Create the destination board before any lock, so its insert never waits under one.
      await repository.ensureBoardInside(db, { ownerId, projectId: destination.id }, defaultTaskKey(destination.slug));
      boards.add(destination.id);
    }
    for (const projectId of [...boards].sort()) await repository.lockBoardInside(db, { ownerId, projectId });
    return repository.findByChat(db, ownerId, chatId, true);
  }

  async function mirror(trx: ProjectTaskTrx, row: TaskRow, chat: ProjectChatSnapshot): Promise<TaskRow> {
    let next = await repository.mirrorTitleInside(trx, row, chat.title, CHAT_ACTOR);
    const archived = chat.lifecycle === "archived";
    if (archived !== (next.archived_at !== null)) {
      next = (await repository.setArchivedInside(trx, { ownerId: next.owner_id, projectId: next.project_id }, next.id, archived, CHAT_ACTOR)).row;
    }
    return next;
  }

  return {
    async canAccessProject(owner, projectId) {
      return (await project(owner, projectId)) !== null;
    },

    async created(trx, owner, chat, ticket) {
      if (owner.type !== "personal" || chat.projectId === null) return;
      const seed = TicketSeedSchema.parse(ticket ?? {});
      const config = await project(owner, chat.projectId);
      if (!config) return;
      await insert(board(trx), owner.ownerId, chat, config, seed);
    },

    async updated(trx, owner, before, after) {
      if (owner.type !== "personal") return;
      const db = board(trx);
      if (after.projectId === null) {
        // Most chats outside a project never had a task: look before taking any board lock.
        if (!(await repository.findByChat(db, owner.ownerId, after.id))) return;
        const row = await lockedTask(db, owner.ownerId, after.id);
        if (!row) return;
        // A chat taken out of its project leaves its task archived on the old board, still carrying the chat's title.
        const titled = await repository.mirrorTitleInside(db, row, after.title, CHAT_ACTOR);
        if (titled.archived_at === null) {
          await repository.setArchivedInside(db, { ownerId: titled.owner_id, projectId: titled.project_id }, titled.id, true, CHAT_ACTOR);
        }
        return;
      }
      const config = await project(owner, after.projectId);
      // The project is gone for this owner: leave its task as it is (nothing to mirror onto).
      if (!config) return;
      const row = await lockedTask(db, owner.ownerId, after.id, config);
      if (!row) {
        // An existing chat gets the backfill's status; only one with no runs, new to this project, starts in To do.
        const runStatus = await repository.latestRunStatusInside(db, after.id);
        const fresh = runStatus === null && before.projectId !== after.projectId;
        await insert(db, owner.ownerId, after, config, { status: fresh ? DIRECT_CHAT_STATUS : backfillStatus(runStatus) });
        return;
      }
      if (row.project_id !== config.id) options.moved?.(owner.ownerId, after.id, row.project_id);
      const placed = row.project_id === config.id ? row : await repository.moveProjectInside(
        db, row, { ownerId: owner.ownerId, projectId: config.id }, defaultTaskKey(config.slug), CHAT_ACTOR,
      );
      // Title and archived state follow the chat; a chat moved back into a project restores its task.
      await mirror(db, placed, after);
    },

    async deleted(trx, owner, chatId) {
      if (owner.type !== "personal") return;
      const db = board(trx);
      const row = await lockedTask(db, owner.ownerId, chatId);
      if (!row) return;
      await repository.deleteTaskInside(db, { ownerId: row.owner_id, projectId: row.project_id }, row.id, CHAT_ACTOR);
    },
  };
}
