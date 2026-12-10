/**
 * Gateway reads and writes behind Studio Schedules (Figma 3e.1–3e.4) and Tasks (3e.5). Views get these through
 * `@matrix-os/client` (spec 2773): the host passes its authenticated request; results are raw JSON that the
 * view adapters validate against the contracts. Every call carries a timeout.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import { callOperation } from "../namespaces.js";
import { httpTransport } from "../transport-http.js";

export type StudioRequest = (path: string, init?: RequestInit) => Promise<Response>;

/** A gateway answer other than 2xx; only the status crosses to the view. */
export class StudioGatewayError extends Error {
  constructor(readonly status: number) { super(`gateway_${status}`); }
}

const TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 30_000;
/** The gateway bounds its provider reads to 15 s; the call waits a little longer. */
const TASKS_TIMEOUT_MS = 20_000;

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
    createCron: (body: {
      name: string; message: string; schedule: Record<string, unknown>;
      notify?: boolean; runAs?: { kind: "agent" | "rabbit" | "shell"; label: string; project: string | null };
    }) => call("/api/cron", post(body)),
    pauseCron: (jobId: string, paused: boolean) =>
      call(`/api/cron/${seg(jobId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ paused }) }),
    /** Spec 2796: `{ runs }` newest first, at most 100. Older gateways answer 404. */
    cronRuns: (jobId: string, signal?: AbortSignal) => call(`/api/cron/${seg(jobId)}/runs`, {}, signal),
    /** Spec 2796: runs the job now; `{ run }`. 409 while it runs, 429 when too many run at once. */
    runCron: (jobId: string) => call(`/api/cron/${seg(jobId)}/run`, post({})),
  };
}
export type StudioScheduleGateway = ReturnType<typeof createStudioScheduleGateway>;

/**
 * Studio Tasks (spec 2797): the gateway's `tasks.*` operations (board tasks plus the owner's Linear and GitHub
 * issues) through the same authenticated request, and the board's start action (spec 2699) for Start agent.
 * Operation results are validated against the contract; failures are `MatrixClientError` codes.
 */
export function createStudioTaskGateway(request: StudioRequest) {
  const call = jsonCaller(request);
  const transport = httpTransport({
    baseUrl: "", auth: { kind: "session" },
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => request(String(input), init)) as typeof fetch,
  });
  const options = (signal?: AbortSignal) => ({ ...(signal ? { signal } : {}), timeoutMs: TASKS_TIMEOUT_MS });
  return {
    listTaskSources: (signal?: AbortSignal) => callOperation(transport, "tasks.sources.list", {}, options(signal)),
    listAssignedTasks: (input: AppOsInput<"tasks.assigned.list">, signal?: AbortSignal) =>
      callOperation(transport, "tasks.assigned.list", input, options(signal)),
    /** No `worktree`: the project's own worktree setting applies (WS-4 b1ba27cb0c). */
    startTask: (slug: string, taskId: string, body: { kind: "chat"; worktree?: "new" | "existing" | "none"; clientRequestId: string }) =>
      call(`/api/projects/${seg(slug)}/tasks/${seg(taskId)}/start`, post(body), undefined, START_TIMEOUT_MS),
  };
}
export type StudioTaskGateway = ReturnType<typeof createStudioTaskGateway>;
