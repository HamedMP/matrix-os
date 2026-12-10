import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod/v4";
import { StartTaskResponseSchema } from "@matrix-os/contracts/project-tasks";
import { currentBearer } from "@/platform/client";
import { jsonOrNull } from "@/platform/json";

/**
 * Studio Tasks on real data (3e.5, spec 2797): the Main computer's `tasks.sources.list` and `tasks.assigned.list`
 * (open project-board tasks plus Linear and GitHub issues). This branch's contracts don't list the operations yet,
 * so they are called by name over `POST /api/v1/<op>` and read leniently. Start agent starts a board task through
 * the board's own start route; Linear and GitHub issues without a board task link to the issue instead.
 */
const TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 30_000;
const PAGES_MAX = 4;
const ROWS_MAX = 200;

const Text = (max: number) => z.string().min(1).max(max);
const TaskSourceSchema = z.object({ id: Text(140), kind: z.enum(["linear", "github", "board"]), label: Text(60) });
export type TaskSource = z.infer<typeof TaskSourceSchema>;
const TaskRowSchema = z.object({
  id: Text(140),
  sourceId: Text(140),
  key: Text(24),
  title: Text(200),
  project: Text(80),
  state: Text(40),
  agent: z.object({ agent: Text(40), status: z.enum(["working", "needs-you", "done", "failed"]) }).nullable(),
  chatId: z.string().regex(/^chat_[A-Za-z0-9_-]{1,128}$/).nullable().optional(),
  url: z.url({ protocol: /^https$/ }).max(500).optional(),
  projectSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional(),
});
export type TaskRow = z.infer<typeof TaskRowSchema>;
const SourcesSchema = z.object({ items: z.array(TaskSourceSchema).max(20) });
const PageSchema = z.object({ items: z.array(TaskRowSchema).max(50), nextCursor: z.string().max(4).nullable() });

export class TasksError extends Error {
  constructor(readonly code: string) { super(code); }
}

async function operation(name: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(`/api/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await currentBearer()}`, "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const body = (await jsonOrNull(response, "tasks")) as { ok?: boolean; result?: unknown; error?: { code?: string } } | null;
  if (!response.ok || !body?.ok) throw new TasksError(body?.error?.code ?? (response.status === 404 ? "not_found" : "unavailable"));
  return body.result;
}

export async function listSources(signal?: AbortSignal): Promise<TaskSource[]> {
  const parsed = SourcesSchema.safeParse(await operation("tasks.sources.list", {}, signal));
  if (!parsed.success) throw new TasksError("unavailable");
  return parsed.data.items;
}

export async function listAssigned(signal?: AbortSignal): Promise<TaskRow[]> {
  const rows: TaskRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAGES_MAX; page += 1) {
    const parsed = PageSchema.safeParse(await operation("tasks.assigned.list", cursor ? { cursor } : {}, signal));
    if (!parsed.success) throw new TasksError("unavailable");
    rows.push(...parsed.data.items.slice(0, ROWS_MAX - rows.length));
    cursor = parsed.data.nextCursor;
    if (!cursor || rows.length >= ROWS_MAX) break;
  }
  return rows;
}

function requestId(): string {
  return `req_${crypto.randomUUID().replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/** Board tasks only. A retry after a timeout keeps the same request id so the gateway resumes it. */
const pendingStarts = new Map<string, string>();
export async function startBoardTask(task: TaskRow): Promise<{ chatId: string | null }> {
  if (!task.projectSlug) throw new TasksError("board_only");
  const clientRequestId = pendingStarts.get(task.id) ?? requestId();
  pendingStarts.set(task.id, clientRequestId);
  if (pendingStarts.size > 100) pendingStarts.delete(pendingStarts.keys().next().value!);
  const timeout = AbortSignal.timeout(START_TIMEOUT_MS);
  const response = await fetch(`/api/projects/${encodeURIComponent(task.projectSlug)}/tasks/${encodeURIComponent(task.id)}/start`, {
    method: "POST",
    headers: { authorization: `Bearer ${await currentBearer()}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: "chat", clientRequestId }),
    signal: timeout,
  });
  const body = await jsonOrNull(response, "tasks");
  if (!response.ok) throw new TasksError(response.status === 404 ? "not_found" : response.status === 409 ? "conflict" : "unavailable");
  const parsed = StartTaskResponseSchema.safeParse(body);
  pendingStarts.delete(task.id);
  if (!parsed.success) throw new TasksError("unavailable");
  return { chatId: parsed.data.task.chatId ?? null };
}

export function tasksErrorMessage(error: unknown): string {
  const code = error instanceof TasksError ? error.code : "unavailable";
  if (code === "not_found") return "Your Main computer can't list tasks yet. Update it and try again.";
  if (code === "board_only") return "Start agent works on project board tasks.";
  if (code === "conflict") return "This task already has an agent.";
  return "Tasks are unavailable right now.";
}

export type TasksState =
  | { status: "loading" }
  | { status: "ready"; sources: TaskSource[]; tasks: TaskRow[] }
  | { status: "error"; message: string };

/** Sources and rows from the Main computer; refreshes on focus (at most every 30 s). */
export function useTasks(enabled: boolean): TasksState & { reload(): void } {
  const [state, setState] = useState<TasksState>({ status: "loading" });
  const last = useRef(0);
  const load = useCallback((signal?: AbortSignal) => {
    last.current = Date.now();
    Promise.all([listSources(signal), listAssigned(signal)])
      .then(([sources, tasks]) => { if (!signal?.aborted) setState({ status: "ready", sources, tasks }); })
      .catch((error: unknown) => {
        if (signal?.aborted) return;
        console.warn("[tasks] list unavailable", error instanceof Error ? error.message : typeof error);
        setState({ status: "error", message: tasksErrorMessage(error) });
      });
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    load(controller.signal);
    const onFocus = () => { if (Date.now() - last.current > 30_000) load(controller.signal); };
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); window.removeEventListener("focus", onFocus); };
  }, [enabled, load]);
  return { ...state, reload: () => load() };
}
