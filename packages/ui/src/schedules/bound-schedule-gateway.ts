import {
  BOT_ROUTINES_PATH, CRON_JOBS_PATH, SCHEDULE_CONTROL_HEADER, SCHEDULE_ROUTINE_CONTROL_VERSION,
  botRoutinePath, boundRoutineControlPath, cronJobRunsPath,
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

export function createBoundScheduleGateway(binding: ComputerBinding): ScheduleGateway {
  let canControlRoutines = false;
  async function call(path: string, init?: ComputerRequestInit, onResponse?: (response: Response) => void): Promise<unknown> {
    binding.signal.throwIfAborted();
    const response = await binding.request(path, { ...init, timeoutMs: 10_000 });
    binding.signal.throwIfAborted();
    if (!response.ok) throw new ScheduleGatewayError(response.status);
    const body: unknown = await response.json();
    binding.signal.throwIfAborted();
    onResponse?.(response);
    return body;
  }

  return {
    listRoutines: (page, signal) => call(`${BOT_ROUTINES_PATH}?${new URLSearchParams({ originVersion: "1", ...page })}`,
      { signal, expectedTarget: true }, (response) => { canControlRoutines = response.headers.get(SCHEDULE_CONTROL_HEADER) === SCHEDULE_ROUTINE_CONTROL_VERSION; }),
    routineDetail: (id, signal) => call(`${botRoutinePath(id)}?originVersion=1`, { signal, expectedTarget: true }),
    listCron: (signal) => call(CRON_JOBS_PATH, { signal }),
    cronRuns: (id, signal) => call(cronJobRunsPath(id), { signal }),
    canControlRoutines: () => canControlRoutines,
    controlRoutine: (id, body) => {
      if (!canControlRoutines) return Promise.reject(new Error("Schedule controls are unavailable on this computer."));
      return call(boundRoutineControlPath(id), { method: "POST", body });
    },
  };
}
