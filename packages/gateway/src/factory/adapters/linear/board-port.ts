/**
 * The board side of Linear intake: find the card linked to a Linear issue,
 * or create it, and make sure the factory owns it. One Linear issue maps to
 * one card (spec 2730 "Duplicate protection").
 *
 * The default port works on the 2699 task service. A card is linked when its
 * external link names the issue, or (until 2699's Linear link is stored) when
 * its title starts with `[ENG-600]`. Creates use a client request id derived
 * from the workspace and issue, so every intake path for the same issue
 * reaches the same card, across restarts and computers.
 */
import { createHash } from "node:crypto";
import type { ActorRef, CreateTaskBody, ListTasksQuery, ProjectTask, UpdateTaskBody } from "@matrix-os/contracts/project-tasks";
import { parseFactoryAssignee } from "@matrix-os/contracts/factory";
import type { LinearIssue } from "./payloads.js";

export interface LinearCard {
  taskId: string;
  revision: number;
  status: string;
  assignee: string | null;
}

export interface LinearBoardPort {
  /** Find or create the card linked to `issue` on the project's board, assigned to `assignee` when the factory does not own it yet. */
  ensureLinkedCard(input: { projectSlug: string; organizationId: string; issue: LinearIssue; assignee: ActorRef; knownTaskId?: string | null }): Promise<LinearCard>;
}

/** The task service calls the port uses (spec 2699 `ProjectTaskService`), with the caller bound by the integrator. */
export interface LinearTaskServicePort {
  listTasks(slug: string, query: ListTasksQuery): Promise<{ tasks: ProjectTask[] }>;
  createTask(slug: string, body: CreateTaskBody): Promise<{ task: ProjectTask }>;
  updateTask(slug: string, taskId: string, body: UpdateTaskBody): Promise<ProjectTask>;
  /** Reads the card the factory store maps the issue to; without it, only the title search links cards. */
  getTask?(slug: string, taskId: string): Promise<ProjectTask>;
}

export function linearCardTitle(issue: LinearIssue): string {
  return `[${issue.identifier}] ${issue.title}`.slice(0, 160);
}

/** Stable create key for an issue: the same on every intake path and retry. */
export function linearCardRequestId(organizationId: string, issueId: string): string {
  return `req_linear_${createHash("sha256").update(`${organizationId}:${issueId}`).digest("hex").slice(0, 40)}`;
}

/** The Linear workspace slug in an issue URL (`https://linear.app/<workspace>/issue/...`). */
function workspaceOf(url: string): string | null {
  return /^https:\/\/linear\.app\/([^/\s]+)\/issue\//.exec(url)?.[1] ?? null;
}

/** True when the card's description links this issue key in a different Linear workspace. */
function linksOtherWorkspace(task: ProjectTask, issue: LinearIssue): boolean {
  const workspace = issue.url ? workspaceOf(issue.url) : null;
  if (!workspace) return false;
  const escaped = issue.identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`https://linear\\.app/([^/\\s]+)/issue/${escaped}(?![A-Za-z0-9-])`, "g");
  for (const match of task.description.matchAll(pattern)) if (match[1] !== workspace) return true;
  return false;
}

function linked(task: ProjectTask, issue: LinearIssue): boolean {
  if (task.externalLink?.provider === "linear") return task.externalLink.key === issue.identifier;
  // Issue keys repeat across Linear workspaces: a card made for another workspace's issue is not this one.
  return task.title.startsWith(`[${issue.identifier}]`) && !linksOtherWorkspace(task, issue);
}

const CREATE_RACE_WAITS_MS = [0, 50, 200, 500] as const;
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const toCard = (task: ProjectTask): LinearCard => ({ taskId: task.id, revision: task.revision, status: task.status, assignee: task.assignee });

function isInvalidRequest(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "invalid_request";
}

export function createTaskServiceLinearBoard(tasks: LinearTaskServicePort): LinearBoardPort {
  async function find(slug: string, issue: LinearIssue): Promise<ProjectTask | null> {
    const { tasks: found } = await tasks.listTasks(slug, { q: `[${issue.identifier}]`, limit: 20, includeArchived: "true" });
    return found.filter((task) => linked(task, issue)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;
  }

  /** The mapped card, when it still exists; a renamed title no longer unlinks it. */
  async function known(slug: string, taskId: string | null | undefined): Promise<ProjectTask | null> {
    if (!taskId || !tasks.getTask) return null;
    try {
      return await tasks.getTask(slug, taskId);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "task_not_found") return null;
      throw error;
    }
  }

  return {
    async ensureLinkedCard({ projectSlug, organizationId, issue, assignee, knownTaskId }) {
      let task = (await known(projectSlug, knownTaskId)) ?? await find(projectSlug, issue);
      if (!task) {
        const body: CreateTaskBody = {
          title: linearCardTitle(issue),
          description: [issue.description, issue.url ? `Linear: ${issue.url}` : ""].filter(Boolean).join("\n\n").slice(0, 50_000),
          status: "todo",
          assignee,
          clientRequestId: linearCardRequestId(organizationId, issue.id),
        };
        try {
          ({ task } = await tasks.createTask(projectSlug, body));
        } catch (error) {
          // Same key from another intake path: either its create is still in flight, or the issue was
          // renamed since the first create. The card exists (or is about to): find it.
          if (!isInvalidRequest(error)) throw error;
          for (const wait of CREATE_RACE_WAITS_MS) {
            await sleep(wait);
            task = await find(projectSlug, issue);
            if (task) break;
          }
          if (!task) throw error;
        }
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (parseFactoryAssignee(task.assignee) || task.archivedAt !== null || (task.status !== "backlog" && task.status !== "todo")) break;
        try {
          task = await tasks.updateTask(projectSlug, task.id, { baseRevision: task.revision, assignee });
          break;
        } catch (error) {
          // A concurrent edit (another intake path assigning it): reload once and re-check.
          const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
          if (code !== "task_revision_conflict" || attempt > 0) throw error;
          task = (await find(projectSlug, issue)) ?? task;
        }
      }
      return toCard(task);
    },
  };
}
