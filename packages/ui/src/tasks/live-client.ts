import { z } from "zod/v4";
import type { StudioTaskGateway } from "@matrix-os/client";
import {
  BoardMemberSchema, ListTasksResponseSchema, StartTaskResponseSchema,
  type ProjectTask, type TaskAgentStatus,
} from "@matrix-os/contracts/project-tasks";
import { TaskListSchema, TaskSchema, TaskSourceListSchema, TASK_LIMITS, type Task, type TaskClient, type TaskSource } from "@matrix-os/contracts/tasks";

/**
 * Studio Tasks on real data (Figma 3e.5): the open tasks assigned to the person on their project boards
 * (spec 2699), keyed by the linked Linear issue when there is one. Start agent prepares the task's chat on
 * a new branch through the board's own start action, all through `@matrix-os/client`'s task gateway.
 */
export interface LiveTaskClientOptions {
  /** `createStudioTaskGateway(hostRequest)` from `@matrix-os/client`. */
  gateway: StudioTaskGateway;
}

const PROJECTS_MAX = 20;
const UNAVAILABLE = "Tasks are unavailable right now.";
const CLOSED = new Set(["done", "canceled"]);
const STATE_WORDS: Record<ProjectTask["status"], string> = {
  backlog: "Backlog", todo: "Todo", in_progress: "In progress", in_review: "In review", done: "Done", canceled: "Canceled",
};
const AGENT_STATUS: Partial<Record<TaskAgentStatus, NonNullable<Task["agent"]>["status"]>> = {
  working: "working", blocked: "needs-you", error: "failed", done: "done",
};

const ProjectsSchema = z.object({ projects: z.array(z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), name: z.string().min(1).max(120) }).loose()).max(500) }).loose();
const MembersSchema = z.object({ members: z.array(BoardMemberSchema).max(500) });
const IdentitySchema = z.object({ handle: z.string().max(80).optional() }).loose();

function requestId(): string {
  const raw = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `req_${raw.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/** The terminal agent's status when one is attached, otherwise the task's chat; idle means no agent yet. */
function agentOf(task: ProjectTask): Task["agent"] {
  const main = task.sessions.find((s) => s.role === "main" && !s.unavailable);
  const session = main && AGENT_STATUS[main.agentStatus] ? { agent: main.harness ?? "agent", status: AGENT_STATUS[main.agentStatus]! } : null;
  if (session) return session;
  const chat = AGENT_STATUS[task.chatStatus];
  return chat ? { agent: "Matrix", status: chat } : null;
}

function sourceOf(task: ProjectTask, projectName: string): TaskSource {
  const team = task.externalLink?.key.split("-")[0];
  if (task.externalLink && team) return { id: `linear-${team}`, kind: "linear", label: `Linear · ${team}` };
  return { id: `board-${projectName}`.slice(0, 140), kind: "board", label: `Board · ${projectName}`.slice(0, 60) };
}

export function createLiveTaskClient(options: LiveTaskClientOptions): TaskClient {
  /** Which project each listed task lives on, for Start. Bounded by the list size. */
  const projectOf = new Map<string, { slug: string; name: string }>();
  const pendingStarts = new Map<string, string>();
  let lastSources: TaskSource[] = [];
  /** The latest load; sources() waits for it, because the page asks for sources and tasks at the same time. */
  let loading: Promise<Task[]> | null = null;

  const { gateway } = options;

  function toTask(task: ProjectTask, projectName: string): Task | null {
    const parsed = TaskSchema.safeParse({
      id: task.id, sourceId: sourceOf(task, projectName).id, key: task.externalLink?.key ?? task.key, title: task.title.slice(0, 200),
      project: projectName, state: STATE_WORDS[task.status], agent: agentOf(task), chatId: task.chatId,
    });
    if (!parsed.success) console.warn("[tasks] task skipped: unsupported shape");
    return parsed.success ? parsed.data : null;
  }

  async function projectTasks(slug: string, name: string, handle: string | undefined, signal?: AbortSignal) {
    const { members } = MembersSchema.parse(await gateway.boardMembers(slug, signal));
    const me = members.find((m) => m.actor.startsWith("user:") && (m.handle === handle || m.handle === "me"));
    if (!me) return [];
    const { tasks } = ListTasksResponseSchema.parse(await gateway.listTasks(slug, me.actor, signal));
    return tasks.filter((t) => t.assignee === me.actor && !CLOSED.has(t.status) && t.archivedAt === null).map((t) => ({ task: t, slug, name }));
  }

  async function load(signal?: AbortSignal): Promise<Task[]> {
      let projects: { slug: string; name: string }[];
      let handle: string | undefined;
      try {
        const [list, identity] = await Promise.all([gateway.listProjects(signal), gateway.identity(signal).catch((failure: unknown) => {
          console.warn("[tasks] identity unavailable", failure instanceof Error ? failure.name : "UnknownError");
          return {};
        })]);
        projects = ProjectsSchema.parse(list).projects.slice(0, PROJECTS_MAX);
        handle = IdentitySchema.parse(identity).handle;
      } catch (failure: unknown) {
        console.warn("[tasks] projects unavailable", failure instanceof Error ? failure.name : "UnknownError");
        throw new Error(UNAVAILABLE);
      }
      const results = await Promise.allSettled(projects.map((p) => projectTasks(p.slug, p.name, handle, signal)));
      const rows: Task[] = [];
      const sources = new Map<string, TaskSource>();
      projectOf.clear();
      for (const result of results) {
        if (result.status === "rejected") { console.warn("[tasks] board unavailable", result.reason instanceof Error ? result.reason.name : "UnknownError"); continue; }
        for (const { task, slug, name } of result.value) {
          const mapped = toTask(task, name);
          if (!mapped || rows.length >= TASK_LIMITS.tasksMax) continue;
          rows.push(mapped);
          projectOf.set(mapped.id, { slug, name });
          const source = sourceOf(task, name);
          if (!sources.has(source.id) && sources.size < TASK_LIMITS.sourcesMax) sources.set(source.id, source);
        }
      }
      if (projects.length > 0 && results.every((r) => r.status === "rejected")) throw new Error(UNAVAILABLE);
      lastSources = [...sources.values()];
      return rows;
  }

  return {
    async list(signal) {
      const current = load(signal);
      loading = current;
      return TaskListSchema.parse({ items: await current });
    },
    async sources() {
      await (loading ?? (loading = load()));
      return TaskSourceListSchema.parse({ items: lastSources });
    },
    async startAgent(taskId) {
      const project = projectOf.get(taskId);
      if (!project) throw new Error(UNAVAILABLE);
      const { slug, name } = project;
      // A start that timed out after the gateway began keeps its id, so a retry resumes it.
      const clientRequestId = pendingStarts.get(taskId) ?? requestId();
      pendingStarts.set(taskId, clientRequestId);
      const started = StartTaskResponseSchema.parse(await gateway.startTask(slug, taskId, { kind: "chat", clientRequestId }));
      pendingStarts.delete(taskId);
      const mapped = toTask(started.task, name);
      if (!mapped) throw new Error(UNAVAILABLE);
      return mapped;
    },
  };
}
