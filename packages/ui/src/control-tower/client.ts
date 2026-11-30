import type { z } from "zod/v4";
import {
  factoryErrorCopy, isFactoryErrorCode, FACTORY_GENERIC_ERROR_COPY,
  type CreateFactoryTaskBodySchema, type DiffResponseSchema, type FactoryCommandName, type FactoryComputerRequestSchema,
  type FactoryComputerResponseSchema, type FactoryEmployee, type FactoryErrorCode, type FactoryFileDetail, type FactoryFileKind,
  type FactoryFileSummary, type FactoryLiveEvent, type FactoryMetrics, type FactoryQuestion, type FactoryRun, type FactoryStatusResponseSchema,
  type FactoryThreadMessage, type FileVersionSummary, type HireEmployeeBodySchema, type ListRunsQuerySchema, type RunDetailResponseSchema,
} from "@matrix-os/contracts/factory/client";

export type FactoryStatus = z.infer<typeof FactoryStatusResponseSchema>;
export type RunDetail = z.infer<typeof RunDetailResponseSchema>;
export type FileDiff = z.infer<typeof DiffResponseSchema>;
export type ListRunsQuery = Partial<Omit<z.input<typeof ListRunsQuerySchema>, "limit">> & { limit?: number };
export type CreateFactoryTaskInput = Omit<z.input<typeof CreateFactoryTaskBodySchema>, "clientRequestId">;
export type HireEmployeeInput = Omit<z.input<typeof HireEmployeeBodySchema>, "clientRequestId" | "runtimeSlot">;
export type ProvisionComputerInput = z.input<typeof FactoryComputerRequestSchema>;
export type ProvisionedComputer = z.infer<typeof FactoryComputerResponseSchema>;

/**
 * The coordinator's `/api/factory/*` paths as Control Tower calls them. The
 * schemas live in `@matrix-os/contracts/factory`; the coordinator mounts the
 * routes at these paths (owner routes for files and employees, member routes
 * for runs, threads, questions and metrics).
 */
export const CONTROL_TOWER_PATHS = {
  status: "/api/factory/status",
  events: "/api/factory/events",
  runs: "/api/factory/runs",
  run: (runId: string) => `/api/factory/runs/${encodeURIComponent(runId)}`,
  runCommands: (runId: string) => `/api/factory/runs/${encodeURIComponent(runId)}/commands`,
  threadMessages: (threadId: string) => `/api/factory/threads/${encodeURIComponent(threadId)}/messages`,
  employeeMessages: (employeeId: string) => `/api/factory/employees/${encodeURIComponent(employeeId)}/messages`,
  questionAnswer: (questionId: string) => `/api/factory/questions/${encodeURIComponent(questionId)}/answer`,
  tasks: "/api/factory/tasks",
  metrics: "/api/factory/metrics",
  employees: "/api/factory/employees",
  employeePins: (employeeId: string) => `/api/factory/employees/${encodeURIComponent(employeeId)}/pins`,
  employeeRetire: (employeeId: string) => `/api/factory/employees/${encodeURIComponent(employeeId)}/retire`,
  files: (kind: FactoryFileKind) => `/api/factory/${kind === "factory" ? "factories" : "roles"}`,
  file: (kind: FactoryFileKind, id: string) => `${CONTROL_TOWER_PATHS.files(kind)}/${encodeURIComponent(id)}`,
  fileVersions: (kind: FactoryFileKind, id: string) => `${CONTROL_TOWER_PATHS.file(kind, id)}/versions`,
  fileDiff: (kind: FactoryFileKind, id: string) => `${CONTROL_TOWER_PATHS.file(kind, id)}/diff`,
  fileRestore: (kind: FactoryFileKind, id: string) => `${CONTROL_TOWER_PATHS.file(kind, id)}/restore`,
  devGithubToken: "/api/factory/setup/dev-github-token",
} as const;

/** The platform route a surface calls to provision a factory computer (Clerk session or Electron device bearer). */
export const FACTORY_COMPUTERS_PATH = "/api/auth/factory/computers";

/**
 * A failed Control Tower request. `message` is always fixed copy: the copy of a
 * known factory error code, or the generic line. Server text is never shown.
 */
export class ControlTowerRequestError extends Error {
  constructor(readonly code: FactoryErrorCode | null = null, readonly status = 0) {
    super(code ? factoryErrorCopy(code) : FACTORY_GENERIC_ERROR_COPY);
    this.name = "ControlTowerRequestError";
  }
}

/**
 * Text that is safe to show for any thrown value. Only a `ControlTowerRequestError`
 * (fixed copy) or a known factory code passes; everything else, including long,
 * provider-, path- or database-looking strings, becomes the generic line.
 */
export function controlTowerErrorText(error: unknown): string {
  if (error instanceof ControlTowerRequestError) return error.message;
  if (isFactoryErrorCode(error)) return factoryErrorCopy(error);
  return FACTORY_GENERIC_ERROR_COPY;
}

/**
 * How a surface provisions a factory computer on the platform. The shell posts
 * with the Clerk session cookie; Electron Desktop posts with its device bearer.
 * Runtime tokens are never used (the platform refuses them).
 */
export interface ControlTowerProvisioner {
  provisionComputer(input: ProvisionComputerInput): Promise<ProvisionedComputer>;
}

export interface MessageTarget {
  threadId?: string;
  employeeId?: string;
}

export interface PostMessageInput {
  body: string;
  questionId?: string;
}

export interface PostedMessage {
  message: FactoryThreadMessage;
  duplicate: boolean;
}

export interface MessagePage {
  messages: readonly FactoryThreadMessage[];
  nextAfterSeq: number | null;
}

/** Change signals: callers refetch what they show. `resync` means signals may have been missed. */
export type ControlTowerEvent = FactoryLiveEvent | { type: "resync" };

/**
 * Everything Control Tower needs from the owner's main computer. The surfaces
 * use `createHttpControlTowerClient`; tests use `createFixtureControlTowerClient`.
 * Every method rejects with `ControlTowerRequestError`.
 */
export interface ControlTowerClient {
  getStatus(): Promise<FactoryStatus>;
  listRuns(query?: ListRunsQuery): Promise<{ runs: readonly FactoryRun[]; nextCursor: string | null }>;
  getRun(runId: string): Promise<RunDetail>;
  listMessages(target: MessageTarget, afterSeq?: number): Promise<MessagePage>;
  postMessage(target: MessageTarget, input: PostMessageInput): Promise<PostedMessage>;
  runCommand(runId: string, command: FactoryCommandName): Promise<{ run: FactoryRun; reply: string | null }>;
  answerQuestion(questionId: string, answer: string): Promise<FactoryQuestion>;
  createTask(input: CreateFactoryTaskInput): Promise<{ taskId: string }>;
  getMetrics(query?: { factoryId?: string; windowDays?: number }): Promise<FactoryMetrics>;
  listEmployees(): Promise<readonly FactoryEmployee[]>;
  /** Provisions a factory computer through the surface's provisioner (skipped for a local employee), then registers the hire. */
  hireEmployee(input: HireEmployeeInput): Promise<FactoryEmployee>;
  pinRole(employeeId: string, input: { roleId: string; roleVersion: number; baseRevision: number }): Promise<FactoryEmployee>;
  retireEmployee(employeeId: string, baseRevision: number): Promise<FactoryEmployee>;
  listFiles(kind: FactoryFileKind): Promise<readonly FactoryFileSummary[]>;
  getFile(kind: FactoryFileKind, id: string, version?: number): Promise<FactoryFileDetail>;
  listVersions(kind: FactoryFileKind, id: string): Promise<readonly FileVersionSummary[]>;
  diff(kind: FactoryFileKind, id: string, a: number, b: number): Promise<FileDiff>;
  /** `baseVersion` is the latest version the owner saw; a newer save makes the restore fail with revision_conflict. */
  restore(kind: FactoryFileKind, id: string, version: number, baseVersion?: number): Promise<{ version: number; summary: FactoryFileSummary }>;
  /** Local test mode, owner only: save the development GitHub token. Nothing about the token comes back. */
  saveDevGithubToken(token: string): Promise<void>;
  /** Returns an unsubscribe function. */
  subscribe(listener: (event: ControlTowerEvent) => void): () => void;
}

/** A `clientRequestId`/`clientMessageId` the contract accepts (`^[A-Za-z0-9_.:-]{8,128}$`). */
export function controlTowerRequestId(prefix = "ct"): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random.replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 128);
}
