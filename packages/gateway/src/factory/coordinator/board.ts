/**
 * The board port over spec 2699's repository: the coordinator reads and moves
 * the owner's cards with the `factory:<id>` actor. Card writes stay one
 * transaction with their activity row; the factory's moves go through the
 * board's registered automation rules (`project-tasks/automation-rules.ts`).
 */
import { createHash, randomUUID } from "node:crypto";
import { formatTaskKey, type ActorRef, type TaskStatus } from "@matrix-os/contracts/project-tasks";
import { TaskAutomationRules, applyAutomationMove } from "../../project-tasks/automation-rules.js";
import type { ProjectTaskCommentRepository } from "../../project-tasks/comments.js";
import type { ProjectTaskRepository, TaskRow } from "../../project-tasks/repository.js";
import { FACTORY_AUTOMATION_RULES, registerFactoryAutomationRules } from "./automation.js";
import type { FactoryBoardPort, FactoryCard } from "./types.js";

export interface ProjectSlugLookup {
  getProject(slug: string, ownerScope?: { type: "user"; id: string }): Promise<
    | { ok: true; project: { id: string; slug: string } }
    | { ok: false; status: number; error: { code: string } }
  >;
}

const LIST_CAP = 500;

function toCard(row: TaskRow, keyPrefix: string | null): FactoryCard {
  return {
    id: row.id, projectId: row.project_id, key: keyPrefix ? formatTaskKey(keyPrefix, Number(row.number)) : null, title: row.title,
    description: row.description, status: row.status as TaskStatus, priority: row.priority, assignee: row.assignee,
    revision: Number(row.revision), archived: row.archived_at !== null, chatId: row.chat_id ?? null, createdAt: new Date(row.created_at),
  };
}

export function createRepositoryBoardPort(options: {
  ownerId: string;
  repository: ProjectTaskRepository;
  comments?: ProjectTaskCommentRepository;
  projects: ProjectSlugLookup;
  /** The board's automation rules; the factory's moves are registered into it. */
  automation?: TaskAutomationRules;
}): FactoryBoardPort {
  const { ownerId, repository } = options;
  const automation = registerFactoryAutomationRules(options.automation ?? new TaskAutomationRules());
  const db = repository.db;
  const keys = new Map<string, string>();

  async function keyFor(projectId: string): Promise<string | null> {
    const cached = keys.get(projectId);
    if (cached) return cached;
    const board = await repository.getBoard({ ownerId, projectId });
    if (!board) return null;
    if (keys.size >= 256) keys.delete(keys.keys().next().value!);
    keys.set(projectId, board.task_key);
    return board.task_key;
  }

  async function rowById(taskId: string): Promise<TaskRow | undefined> {
    return db.selectFrom("project_tasks").selectAll().where("owner_id", "=", ownerId).where("id", "=", taskId)
      .where("deleted_at", "is", null).executeTakeFirst();
  }

  return {
    async resolveProject(slug) {
      const result = await options.projects.getProject(slug, { type: "user", id: ownerId });
      if (!result.ok) {
        if (result.status !== 404 && result.status !== 400) console.warn("[factory] project lookup failed", result.error.code);
        return null;
      }
      const board = await repository.getBoard({ ownerId, projectId: result.project.id });
      return { projectId: result.project.id, taskKey: board?.task_key ?? "TASK" };
    },
    async listAssignedCards(projectId, assignees) {
      if (assignees.length === 0) return [];
      const rows = await db.selectFrom("project_tasks").selectAll()
        .where("owner_id", "=", ownerId).where("project_id", "=", projectId)
        .where("deleted_at", "is", null).where("archived_at", "is", null)
        .where("assignee", "in", [...assignees]).orderBy("created_at").limit(LIST_CAP).execute();
      const key = await keyFor(projectId);
      return rows.map((row) => toCard(row, key));
    },
    async getCard(taskId) {
      const row = await rowById(taskId);
      return row ? toCard(row, await keyFor(row.project_id)) : null;
    },
    async moveCard(taskId, ruleName, actor) {
      const row = await rowById(taskId);
      if (!row) return null;
      const rule = automation.get(FACTORY_AUTOMATION_RULES[ruleName].id);
      if (!rule) throw new Error(`Automation rule for ${ruleName} is not registered`);
      const moved = await applyAutomationMove(db, { ownerId, projectId: row.project_id }, taskId, rule, actor as ActorRef);
      return moved ? toCard(moved.row, await keyFor(row.project_id)) : null;
    },
    async recentComments(taskId, limit) {
      if (!options.comments) return [];
      const row = await rowById(taskId);
      if (!row) return [];
      const { rows } = await options.comments.list({ ownerId, projectId: row.project_id }, taskId, undefined, Math.min(limit, 50));
      return rows.map((comment) => ({ author: comment.author, body: comment.body, at: new Date(comment.created_at) }))
        .sort((a, b) => b.at.getTime() - a.at.getTime());
    },
    async createCard(projectId, input) {
      const payloadHash = createHash("sha256").update(JSON.stringify([input.title, input.description, input.assignee])).digest("hex");
      const { row } = await repository.createTask({ ownerId, projectId }, {
        id: `task_${randomUUID().replace(/-/g, "")}`, title: input.title, description: input.description, status: "todo",
        // Board request ids are `req_…`; the factory key may hold `.` and `:`, so it is hashed into one.
        assignee: input.assignee as ActorRef, payloadHash,
        clientRequestId: `req_factory_${createHash("sha256").update(input.clientRequestId).digest("hex").slice(0, 40)}`,
      }, "system:factory");
      return toCard(row, await keyFor(projectId));
    },
  };
}
