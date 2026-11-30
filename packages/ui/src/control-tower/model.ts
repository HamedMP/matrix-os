/**
 * Pure Control Tower derivations (spec 2730 "Control Tower UI" and "Metrics").
 * Components and tests share these; nothing here allocates per render on its
 * own: callers memoize the results they keep.
 */
import {
  RunIdSchema, EmployeeIdSchema, FactorySlugSchema, StageKind,
  type CostBasis, type EmployeeStatus, type FactoryEmployee, type FactoryMetrics, type FactoryRun, type FactoryThreadMessage,
  type RunOutcome, type RunStatus, type ThreadChannel, type UsageTotals,
} from "@matrix-os/contracts/factory/client";

export type RunColumnId = "queued" | "implement" | "review" | "checks" | "ship" | "done";

export const RUN_COLUMNS: readonly { id: RunColumnId; label: string }[] = [
  { id: "queued", label: "Queued" },
  { id: "implement", label: "Implement" },
  { id: "review", label: "Review" },
  { id: "checks", label: "Checks" },
  { id: "ship", label: "Ship gate" },
  { id: "done", label: "Done" },
];

/** Ended runs shown in Done; older ones stay reachable through the run list query. */
export const DONE_COLUMN_LIMIT = 20;

const ENDED: ReadonlySet<RunStatus> = new Set(["done", "failed", "cancelled"]);

export function isRunEnded(run: Pick<FactoryRun, "status">): boolean {
  return ENDED.has(run.status);
}

/** Stage id → kind, from the factory file (a stage's kind defaults to its id). */
export type StageKindMap = Readonly<Record<string, StageKind>>;

export function runColumn(run: FactoryRun, stageKinds: StageKindMap = {}): RunColumnId {
  if (isRunEnded(run)) return "done";
  if (run.status === "queued" || run.currentStage === null) return "queued";
  if (run.status === "waiting_ci") return "checks";
  // Members cannot read factory definitions: the run's own stage kind places a custom id such as `qa`.
  const kind = run.currentStageKind ?? stageKinds[run.currentStage] ?? (StageKind.safeParse(run.currentStage).success ? run.currentStage as StageKind : null);
  if (kind === "review") return "review";
  if (kind === "checks" || kind === "verify") return "checks";
  if (kind === "ship") return "ship";
  return "implement";
}

export type RunColumns = Record<RunColumnId, FactoryRun[]>;

function emptyColumns(): RunColumns {
  return { queued: [], implement: [], review: [], checks: [], ship: [], done: [] };
}

/** Active columns oldest first (work in arrival order); Done newest first, capped. */
export function groupRunsByColumn(runs: readonly FactoryRun[], stageKinds: StageKindMap = {}): RunColumns {
  const columns = emptyColumns();
  for (const item of runs) columns[runColumn(item, stageKinds)].push(item);
  for (const id of ["queued", "implement", "review", "checks", "ship"] as const) {
    columns[id].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  columns.done.sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));
  columns.done.splice(DONE_COLUMN_LIMIT);
  return columns;
}

export const COST_BASIS_LABEL: Record<CostBasis, string> = {
  metered: "metered",
  estimated: "estimated",
  api_equivalent: "api-equivalent",
  unknown: "unknown",
};

export function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** Cost with its basis, always. An unknown basis shows no number. */
export function costText(usage: Pick<UsageTotals, "costUsd" | "costBasis">): string {
  if (usage.costBasis === "unknown") return "Cost unknown";
  return `${formatUsd(usage.costUsd)} ${COST_BASIS_LABEL[usage.costBasis]}`;
}

export function usageTokens(usage: UsageTotals): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(count);
}

export function formatMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "–";
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded}m`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function minutesBetween(startIso: string | null, endIso: string | null, nowMs: number): number | null {
  if (!startIso) return null;
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : nowMs;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, (end - start) / 60_000) : null;
}

/** The metrics strip: runs, merged clean rate, cost per merged PR per basis, cycle time. */
export function metricsSummary(metrics: FactoryMetrics): string[] {
  const parts = [`Runs ${metrics.windowDays}d ${metrics.runs}`];
  if (metrics.mergedCleanRate !== null) parts.push(`Merged clean ${Math.round(metrics.mergedCleanRate * 100)}%`);
  for (const entry of metrics.costPerMergedPr) {
    if (entry.basis === "unknown" || entry.mergedPrs === 0) continue;
    parts.push(`${formatUsd(entry.costUsd)}/merged PR (${COST_BASIS_LABEL[entry.basis]})`);
  }
  if (metrics.cycleTimeMedianMinutes !== null) parts.push(`Cycle ${formatMinutes(metrics.cycleTimeMedianMinutes)}`);
  return parts;
}

export const CHANNEL_LABEL: Record<ThreadChannel, string> = {
  chat: "card chat",
  control_tower: "Control Tower",
  slack: "Slack",
  linear: "Linear",
  github: "GitHub",
};

export function threadChannelsText(channels: readonly ThreadChannel[]): string {
  return channels.map((channel) => CHANNEL_LABEL[channel]).join(" · ");
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  waiting_human: "Waiting for a person",
  waiting_ci: "Waiting for CI",
  paused: "Paused",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const RUN_OUTCOME_LABEL: Record<RunOutcome, string> = {
  merged_clean: "Merged clean",
  merged_rework: "Merged after rework",
  closed_unmerged: "Closed unmerged",
  closed_by_person: "Closed by a person",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const EMPLOYEE_STATUS_LABEL: Record<EmployeeStatus, string> = {
  provisioning: "Setting up",
  needs_login: "Needs login",
  ready: "Ready",
  busy: "Working",
  unreachable: "Unreachable",
  retired: "Retired",
};

export type Semantic = "success" | "warning" | "danger" | "info" | "neutral";

export function employeeSemantic(status: EmployeeStatus): Semantic {
  if (status === "ready") return "success";
  if (status === "busy") return "info";
  if (status === "needs_login" || status === "provisioning") return "warning";
  if (status === "unreachable") return "danger";
  return "neutral";
}

export function runSemantic(run: Pick<FactoryRun, "status" | "outcome">): Semantic {
  if (run.outcome === "merged_clean") return "success";
  if (run.status === "failed") return "danger";
  if (run.status === "waiting_human" || run.status === "paused") return "warning";
  if (run.status === "running" || run.status === "waiting_ci") return "info";
  return "neutral";
}

/** A message author's display name: its stored name, the employee's name, or a short fallback. */
export function authorLabel(message: Pick<FactoryThreadMessage, "author" | "authorName">, employees: readonly FactoryEmployee[]): string {
  if (message.authorName) return message.authorName;
  if (message.author.startsWith("employee:")) {
    const id = message.author.slice("employee:".length);
    return employees.find((employee) => employee.id === id)?.name ?? "Employee";
  }
  if (message.author.startsWith("factory:")) return "Factory";
  if (message.author.startsWith("system:")) return "Matrix";
  if (message.author.startsWith("agent:")) return "Agent";
  if (message.author.startsWith("external:")) return "Guest";
  return "Teammate";
}

// ---------------------------------------------------------------------------
// Selection, remembered per surface so it survives reloads and presentation switches.

export type ControlTowerTab = "runs" | "employees" | "factories" | "roles";
export const CONTROL_TOWER_TABS: readonly { id: ControlTowerTab; label: string }[] = [
  { id: "runs", label: "Runs" },
  { id: "employees", label: "Employees" },
  { id: "factories", label: "Factories" },
  { id: "roles", label: "Roles" },
];

export interface ControlTowerSelection {
  tab: ControlTowerTab;
  factoryId: string | null;
  runId: string | null;
  employeeId: string | null;
  fileId: string | null;
}

export const DEFAULT_SELECTION: ControlTowerSelection = Object.freeze({
  tab: "runs", factoryId: null, runId: null, employeeId: null, fileId: null,
});

export interface SelectionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const TAB_IDS: ReadonlySet<string> = new Set(CONTROL_TOWER_TABS.map((tab) => tab.id));
const MAX_STORED_BYTES = 2048;

function validId(value: unknown, check: (value: string) => boolean): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && check(value) ? value : undefined;
}

export function parseControlTowerSelection(raw: unknown): ControlTowerSelection | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.tab !== "string" || !TAB_IDS.has(value.tab)) return null;
  const factoryId = validId(value.factoryId, (id) => FactorySlugSchema.safeParse(id).success);
  const runId = validId(value.runId, (id) => RunIdSchema.safeParse(id).success);
  const employeeId = validId(value.employeeId, (id) => EmployeeIdSchema.safeParse(id).success);
  const fileId = validId(value.fileId, (id) => FactorySlugSchema.safeParse(id).success);
  if (factoryId === undefined || runId === undefined || employeeId === undefined || fileId === undefined) return null;
  return { tab: value.tab as ControlTowerTab, factoryId, runId, employeeId, fileId };
}

export function readControlTowerSelection(storage: SelectionStorage | undefined, key: string): ControlTowerSelection {
  if (!storage) return DEFAULT_SELECTION;
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_STORED_BYTES) return DEFAULT_SELECTION;
    return parseControlTowerSelection(JSON.parse(raw)) ?? DEFAULT_SELECTION;
  } catch (error: unknown) {
    // Sandboxed or private storage throws SecurityError; malformed JSON throws SyntaxError. Both mean "nothing remembered".
    console.warn("[control-tower] selection unavailable:", error instanceof Error ? error.name : typeof error);
    return DEFAULT_SELECTION;
  }
}

export function writeControlTowerSelection(storage: SelectionStorage | undefined, key: string, selection: ControlTowerSelection): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(selection));
  } catch (error: unknown) {
    console.warn("[control-tower] selection not saved:", error instanceof Error ? error.name : typeof error);
  }
}

/** One key per surface family: Web Desktop and Web Canvas share `web`, Electron Desktop uses `desktop`. */
export function controlTowerSelectionKey(surface: "web" | "desktop"): string {
  return `matrix.control-tower.selection.v1:${surface}`;
}
