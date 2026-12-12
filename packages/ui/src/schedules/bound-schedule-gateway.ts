import {
  BOT_ROUTINES_PATH, BOUND_CRON_JOBS_PATH, SCHEDULE_CONTROL_HEADER, SCHEDULE_ROUTINE_CONTROL_VERSION,
  botRoutinePath, boundCronJobRunsPath, boundRoutineControlPath,
} from "@matrix-os/contracts/schedules";
import type { ComputerBinding, ComputerRequestInit } from "../computers/computer-binding.js";

class ScheduleGatewayError extends Error {
  constructor(readonly status: number) { super(`gateway_${status}`); }
}

type RoutineCursor = { before: string; beforeId: string };
type RoutineControl = { status: "active" | "paused"; baseRevision: number };

export interface ScheduleGateway {
  listRoutines(cursor?: RoutineCursor, signal?: AbortSignal): Promise<unknown>;
  routineDetail(id: string, signal?: AbortSignal): Promise<unknown>;
  listCron(signal?: AbortSignal): Promise<unknown>;
  cronRuns(id: string, signal?: AbortSignal): Promise<unknown>;
  canControlRoutines?(): boolean;
  controlRoutine?(id: string, body: RoutineControl): Promise<unknown>;
  pauseCron?(id: string, paused: boolean): Promise<unknown>;
  createCron?(body: { name: string; message: string; schedule: Record<string, unknown>;
    notify?: boolean; runAs?: { kind: "agent" | "rabbit" | "shell"; label: string; project: string | null } }): Promise<unknown>;
  runCron?(id: string): Promise<unknown>;
}

export function createBoundScheduleGateway(binding: ComputerBinding): ScheduleGateway & { signal: AbortSignal } {
  let canControlRoutines = false;
  const retired = new AbortController();
  const signal = AbortSignal.any([binding.signal, retired.signal]);
  async function call(path: string, init?: ComputerRequestInit, onResponse?: (response: Response) => void): Promise<unknown> {
    signal.throwIfAborted();
    const requestSignal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal;
    const response = await binding.request(path, { ...init, signal: requestSignal, timeoutMs: 10_000 });
    if (init?.expectedTarget && [401, 403, 409].includes(response.status)) retired.abort();
    requestSignal.throwIfAborted();
    if (!response.ok) throw new ScheduleGatewayError(response.status);
    const body: unknown = await response.json();
    requestSignal.throwIfAborted();
    onResponse?.(response);
    return body;
  }

  return {
    signal,
    listRoutines: (page, signal) => call(`${BOT_ROUTINES_PATH}?${new URLSearchParams({ originVersion: "1", ...page })}`,
      { signal, expectedTarget: true }, (response) => { canControlRoutines = response.headers.get(SCHEDULE_CONTROL_HEADER) === SCHEDULE_ROUTINE_CONTROL_VERSION; }),
    routineDetail: (id, signal) => call(`${botRoutinePath(id)}?originVersion=1`, { signal, expectedTarget: true }),
    listCron: (signal) => call(BOUND_CRON_JOBS_PATH, { signal, expectedTarget: true }),
    async cronRuns(id, signal) {
      try {
        return await call(boundCronJobRunsPath(id), { signal, expectedTarget: true });
      } catch (error: unknown) {
        // A runtime without the guarded route cannot verify history for this binding.
        if (error instanceof ScheduleGatewayError && error.status === 404) throw new ScheduleGatewayError(503);
        throw error;
      }
    },
    canControlRoutines: () => canControlRoutines,
    controlRoutine: (id, body) => {
      if (!canControlRoutines) return Promise.reject(new Error("Schedule controls are unavailable on this computer."));
      return call(boundRoutineControlPath(id), { method: "POST", body });
    },
  };
}
