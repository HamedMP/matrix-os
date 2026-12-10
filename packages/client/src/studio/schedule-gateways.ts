/**
 * Gateway reads and writes behind Studio Schedules (Figma 3e.1–3e.4) and Tasks (3e.5). Views get these through
 * `@matrix-os/client` (spec 2773): the host passes its authenticated request; results are raw JSON that the
 * view adapters validate against the contracts. Every call carries a timeout.
 */
export type StudioRequest = (path: string, init?: RequestInit) => Promise<Response>;

/** A gateway answer other than 2xx; only the status crosses to the view. */
export class StudioGatewayError extends Error {
  constructor(readonly status: number) { super(`gateway_${status}`); }
}

const TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 30_000;

function jsonCaller(request: StudioRequest) {
  return async (path: string, init: RequestInit = {}, signal?: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<unknown> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await request(path, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new StudioGatewayError(response.status);
    return response.json();
  };
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const seg = (value: string) => encodeURIComponent(value);

/** Bot routines (WS-4) and the Matrix agent's cron jobs. */
export function createStudioScheduleGateway(request: StudioRequest) {
  const call = jsonCaller(request);
  return {
    listRoutines: (page?: { before: string; beforeId: string }, signal?: AbortSignal) =>
      call(`/api/bot-routines${page ? `?${new URLSearchParams(page)}` : ""}`, {}, signal),
    routineDetail: (routineId: string, signal?: AbortSignal) => call(`/api/bot-routines/${seg(routineId)}`, {}, signal),
    controlRoutine: (routineId: string, body: { status: "active" | "paused"; baseRevision: number }) =>
      call(`/api/bot-routines/${seg(routineId)}/control`, post(body)),
    listCron: (signal?: AbortSignal) => call("/api/cron", {}, signal),
    createCron: (body: { name: string; message: string; schedule: Record<string, unknown> }) => call("/api/cron", post(body)),
    pauseCron: (jobId: string, paused: boolean) =>
      call(`/api/cron/${seg(jobId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ paused }) }),
  };
}
export type StudioScheduleGateway = ReturnType<typeof createStudioScheduleGateway>;

/** Project boards (spec 2699) for the tasks assigned to the owner. */
export function createStudioTaskGateway(request: StudioRequest) {
  const call = jsonCaller(request);
  return {
    listProjects: (signal?: AbortSignal) => call("/api/workspace/projects", {}, signal),
    identity: (signal?: AbortSignal) => call("/api/identity", {}, signal),
    boardMembers: (slug: string, signal?: AbortSignal) => call(`/api/projects/${seg(slug)}/board/members`, {}, signal),
    listTasks: (slug: string, assignee: string, signal?: AbortSignal) =>
      call(`/api/projects/${seg(slug)}/tasks?${new URLSearchParams({ assignee })}`, {}, signal),
    /** No `worktree`: the project's own worktree setting applies (WS-4 b1ba27cb0c). */
    startTask: (slug: string, taskId: string, body: { kind: "chat"; worktree?: "new" | "existing" | "none"; clientRequestId: string }) =>
      call(`/api/projects/${seg(slug)}/tasks/${seg(taskId)}/start`, post(body), undefined, START_TIMEOUT_MS),
  };
}
export type StudioTaskGateway = ReturnType<typeof createStudioTaskGateway>;
