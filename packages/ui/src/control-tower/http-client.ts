import type { z } from "zod/v4";
import {
  AnswerQuestionResponseSchema, CreateFactoryTaskResponseSchema, DiffResponseSchema, EmployeeIdSchema, EmployeeResponseSchema,
  FactoryErrorResponseSchema, FactoryFileDetailSchema, FactorySlugSchema, FactoryStatusResponseSchema, ListEmployeesResponseSchema,
  ListFactoryFilesResponseSchema, ListMessagesResponseSchema, ListRunsResponseSchema, ListVersionsResponseSchema, MetricsResponseSchema,
  PostFactoryMessageResponseSchema, QuestionIdSchema, RunCommandResponseSchema, RunDetailResponseSchema, RunIdSchema,
  SaveDevGithubTokenResponseSchema, SaveFactoryFileResponseSchema, ThreadIdSchema, type FactoryFileKind,
} from "@matrix-os/contracts/factory/client";
import {
  CONTROL_TOWER_PATHS, ControlTowerRequestError, controlTowerRequestId,
  type ControlTowerClient, type ControlTowerEvent, type ControlTowerProvisioner, type HireEmployeeInput, type MessageTarget,
} from "./client.js";
import { createControlTowerEventFeed } from "./event-feed.js";

export interface HttpControlTowerClientOptions {
  /** The gateway base, as `getGatewayUrl()` returns it (origin plus any `/vm/<handle>` prefix). */
  gatewayUrl: string;
  /** The surface's platform provisioning adapter; omitted, only local employees can be hired. */
  provisioner?: ControlTowerProvisioner;
  fetch?: typeof globalThis.fetch;
}

const REQUEST_TIMEOUT_MS = 10_000;
/** A run detail with 1000 events of 8 KiB each stays under this. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

const MAX_PENDING_HIRES = 16;

interface PendingHire {
  clientRequestId: string;
  runtimeSlot?: string;
}

function hireKey(input: HireEmployeeInput): string {
  return JSON.stringify([input.name.trim().toLowerCase(), input.accessSource, input.local === true]);
}

interface RequestOptions<T> {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  schema: z.ZodType<T>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function checked(schema: z.ZodType<string>, value: string): string {
  if (!schema.safeParse(value).success) throw new ControlTowerRequestError("not_found", 404);
  return value;
}

/**
 * `ControlTowerClient` over the coordinator's `/api/factory/*` routes. Every
 * response is checked against the spec 2730 contract; failures surface as
 * `ControlTowerRequestError` with fixed copy. Ids are validated before they
 * reach a URL.
 */
export function createHttpControlTowerClient(options: HttpControlTowerClientOptions): ControlTowerClient {
  // Every call below passes `signal: AbortSignal.timeout(...)`.
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const gateway = options.gatewayUrl.replace(/\/+$/, "");

  async function request<T>(path: string, { method = "GET", query, body, schema }: RequestOptions<T>): Promise<T> {
    const url = new URL(`${gateway}${path}`, typeof window === "undefined" ? "http://localhost" : window.location.href);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetcher(url.toString(), {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      console.warn("[control-tower] request failed", method, errorName(error));
      throw new ControlTowerRequestError();
    }
    const payload = await readJson(response);
    if (!response.ok) {
      const failure = FactoryErrorResponseSchema.safeParse(payload);
      throw new ControlTowerRequestError(failure.success ? failure.data.error.code : null, response.status);
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      console.warn("[control-tower] response did not match the contract", method, response.status);
      throw new ControlTowerRequestError(null, response.status);
    }
    return parsed.data;
  }

  async function readJson(response: Response): Promise<unknown> {
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_RESPONSE_BYTES) return undefined;
    try {
      const text = await response.text();
      return text.length > MAX_RESPONSE_BYTES || text === "" ? undefined : JSON.parse(text) as unknown;
    } catch (error: unknown) {
      console.warn("[control-tower] response body could not be read", response.status, errorName(error));
      return undefined;
    }
  }

  function messagesPath(target: MessageTarget): string {
    if (target.threadId) return CONTROL_TOWER_PATHS.threadMessages(checked(ThreadIdSchema, target.threadId));
    if (target.employeeId) return CONTROL_TOWER_PATHS.employeeMessages(checked(EmployeeIdSchema, target.employeeId));
    throw new ControlTowerRequestError("invalid_request", 400);
  }

  // Unfinished hires by name, access source and placement; bounded, oldest dropped first.
  const pendingHires = new Map<string, PendingHire>();
  function rememberHire(key: string, hire: PendingHire): void {
    pendingHires.delete(key);
    pendingHires.set(key, hire);
    while (pendingHires.size > MAX_PENDING_HIRES) pendingHires.delete(pendingHires.keys().next().value!);
  }

  const fileId = (id: string) => checked(FactorySlugSchema, id);
  const events = createControlTowerEventFeed({ url: `${gateway}${CONTROL_TOWER_PATHS.events}`, fetch: fetcher });

  return {
    getStatus: async () => request(CONTROL_TOWER_PATHS.status, { schema: FactoryStatusResponseSchema }),
    saveDevGithubToken: async (token) => {
      await request(CONTROL_TOWER_PATHS.devGithubToken, { method: "POST", body: { token }, schema: SaveDevGithubTokenResponseSchema });
    },
    listRuns: async (query = {}) => request(CONTROL_TOWER_PATHS.runs, {
      query: { factoryId: query.factoryId, status: query.status, active: query.active, cursor: query.cursor, limit: query.limit ?? 100 },
      schema: ListRunsResponseSchema,
    }),
    getRun: async (runId) => request(CONTROL_TOWER_PATHS.run(checked(RunIdSchema, runId)), { schema: RunDetailResponseSchema }),
    listMessages: async (target, afterSeq) => request(messagesPath(target), { query: { afterSeq, limit: 200 }, schema: ListMessagesResponseSchema }),
    postMessage: async (target, input) => request(messagesPath(target), {
      method: "POST",
      body: { clientMessageId: controlTowerRequestId("msg"), body: input.body, ...(input.questionId ? { questionId: checked(QuestionIdSchema, input.questionId) } : {}) },
      schema: PostFactoryMessageResponseSchema,
    }),
    runCommand: async (runId, command) => request(CONTROL_TOWER_PATHS.runCommands(checked(RunIdSchema, runId)), {
      method: "POST", body: { clientRequestId: controlTowerRequestId("cmd"), command }, schema: RunCommandResponseSchema,
    }),
    answerQuestion: async (questionId, answer) => (await request(CONTROL_TOWER_PATHS.questionAnswer(checked(QuestionIdSchema, questionId)), {
      method: "POST", body: { clientRequestId: controlTowerRequestId("ans"), answer }, schema: AnswerQuestionResponseSchema,
    })).question,
    createTask: async (input) => request(CONTROL_TOWER_PATHS.tasks, {
      method: "POST", body: { clientRequestId: controlTowerRequestId("task"), ...input }, schema: CreateFactoryTaskResponseSchema,
    }),
    getMetrics: async (query = {}) => (await request(CONTROL_TOWER_PATHS.metrics, {
      query: { factoryId: query.factoryId, windowDays: query.windowDays ?? 7 }, schema: MetricsResponseSchema,
    })).metrics,
    listEmployees: async () => (await request(CONTROL_TOWER_PATHS.employees, { schema: ListEmployeesResponseSchema })).employees,
    hireEmployee: async (input) => {
      // A retry of the same hire keeps its request id and provisioned slot, so it never asks for a second computer.
      const key = hireKey(input);
      const pending = pendingHires.get(key);
      const clientRequestId = pending?.clientRequestId ?? controlTowerRequestId("hire");
      let runtimeSlot: string | undefined = pending?.runtimeSlot;
      if (!pending) rememberHire(key, { clientRequestId });
      if (!input.local && !runtimeSlot) {
        if (!options.provisioner) throw new ControlTowerRequestError("provisioning_refused", 403);
        let computer;
        try {
          computer = await options.provisioner.provisionComputer({ clientRequestId, employeeName: input.name, accessSource: input.accessSource });
        } catch (error: unknown) {
          if (error instanceof ControlTowerRequestError) throw error;
          console.warn("[control-tower] provisioning failed", errorName(error));
          throw new ControlTowerRequestError();
        }
        runtimeSlot = computer.runtimeSlot;
        rememberHire(key, { clientRequestId, runtimeSlot });
      }
      const employee = (await request(CONTROL_TOWER_PATHS.employees, {
        method: "POST", body: { clientRequestId, ...input, ...(runtimeSlot ? { runtimeSlot } : {}) }, schema: EmployeeResponseSchema,
      })).employee;
      pendingHires.delete(key);
      return employee;
    },
    pinRole: async (employeeId, input) => (await request(CONTROL_TOWER_PATHS.employeePins(checked(EmployeeIdSchema, employeeId)), {
      method: "POST", body: { roleId: fileId(input.roleId), roleVersion: input.roleVersion, baseRevision: input.baseRevision }, schema: EmployeeResponseSchema,
    })).employee,
    retireEmployee: async (employeeId, baseRevision) => (await request(CONTROL_TOWER_PATHS.employeeRetire(checked(EmployeeIdSchema, employeeId)), {
      method: "POST", body: { baseRevision }, schema: EmployeeResponseSchema,
    })).employee,
    listFiles: async (kind: FactoryFileKind) => (await request(CONTROL_TOWER_PATHS.files(kind), { schema: ListFactoryFilesResponseSchema })).files,
    getFile: async (kind, id, version) => request(CONTROL_TOWER_PATHS.file(kind, fileId(id)), { query: { version }, schema: FactoryFileDetailSchema }),
    listVersions: async (kind, id) => (await request(CONTROL_TOWER_PATHS.fileVersions(kind, fileId(id)), { schema: ListVersionsResponseSchema })).versions,
    diff: async (kind, id, a, b) => request(CONTROL_TOWER_PATHS.fileDiff(kind, fileId(id)), { query: { a, b }, schema: DiffResponseSchema }),
    restore: async (kind, id, version, baseVersion) => request(CONTROL_TOWER_PATHS.fileRestore(kind, fileId(id)), {
      method: "POST", body: baseVersion === undefined ? { version } : { version, baseVersion }, schema: SaveFactoryFileResponseSchema,
    }),
    subscribe: (listener: (event: ControlTowerEvent) => void) => events.subscribe(listener),
  };
}
