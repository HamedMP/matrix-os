/**
 * Choosing an employee for a stage and building its `stage.dispatch` (spec
 * 2730 "Employees", "Stage engine" 2). Prior results are recomputed from the
 * store at dispatch time, so a retry or a restart sends the same inputs.
 */
import {
  FACTORY_LIMITS, digestLine, utf8Bytes,
  type FactoryDefinition, type FactoryRelayMessageOf, type FactoryStage,
} from "@matrix-os/contracts/factory";
import type { EmployeeRow, RunRow, StageRunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import { isApprovalAnswer, isPrBlocked } from "./pr-limits.js";
import { orderedStageRuns, reviewRoundsInCycle } from "./run-ops.js";
import { truncateBytes } from "./threads-port.js";
import type { FactoryCard } from "./types.js";

/** Employee states that may take work (a busy one is refused by the one-active-stage index). */
const WORKING_STATES = new Set(["ready", "busy"]);
const PRIOR_BYTES = 30 * 1024;
/** Serialized dispatch budget: the relay limit less room for the platform's handling. */
const DISPATCH_BYTES = FACTORY_LIMITS.relayBodyBytes - 1024;

export type DispatchKind = "implement" | "review" | "checks";

/**
 * Candidates in preference order: the preferred employee (the card's pinned
 * employee, or the implementer for checks), then the least recently busy with
 * the role. `exclude` (the employee a retry left) goes last, used only when
 * nobody else can take it.
 */
export async function candidateEmployees(
  ctx: CoordinatorContext,
  roleId: string,
  options: { preferred?: string | null; exclude?: string | null } = {},
): Promise<EmployeeRow[]> {
  const withRole = (await ctx.store.employeesWithRole(roleId)).filter((employee) => WORKING_STATES.has(employee.status));
  const ordered: EmployeeRow[] = [];
  const preferred = options.preferred ? withRole.find((employee) => employee.id === options.preferred) : undefined;
  if (preferred) ordered.push(preferred);
  for (const employee of withRole) if (employee !== preferred && employee.id !== options.exclude) ordered.push(employee);
  const excluded = withRole.find((employee) => employee.id === options.exclude && employee !== preferred);
  if (excluded) ordered.push(excluded);
  return ordered;
}

function bounded(value: Record<string, unknown>, max = PRIOR_BYTES): Record<string, unknown> {
  const text = JSON.stringify(value);
  return utf8Bytes(text) <= max ? value : { truncated: true, text: truncateBytes(text, max - 64) };
}

/** Latest finished result of a stage run matching `filter`, newest first. */
function latest(stages: readonly StageRunRow[], filter: (stage: StageRunRow) => boolean): StageRunRow | undefined {
  return [...stages].reverse().find(filter);
}

/** Prior results for a stage run: review findings for a fix, check output or rework messages for an implement. */
export async function priorFor(ctx: CoordinatorContext, run: RunRow, stageRun: StageRunRow, def: FactoryDefinition): Promise<Record<string, unknown>> {
  const stages = (await orderedStageRuns(ctx, run.id)).filter((stage) => stage.id !== stageRun.id);
  const stage = def.stages.find((candidate) => candidate.id === stageRun.stage_id);
  if (stageRun.stage_kind === "implement" && stage?.kind === "review") {
    const review = latest(stages, (row) => row.stage_id === stage.id && row.stage_kind === "review" && row.status === "finished");
    return bounded({ kind: "review_findings", findings: review?.result ?? null });
  }
  if (stageRun.stage_kind === "review") {
    const round = reviewRoundsInCycle(stages, stageRun.stage_id) + 1;
    return { kind: "review_round", round };
  }
  if (stageRun.stage_kind !== "implement") return {};
  // The stage run this implement follows (failed implement attempts skipped: a retry sends the same inputs). A rework saved after it
  // wins; checks failures and PR-limits approvals are read from stage runs and questions, which outlast the event log's cap.
  const cause = latest(stages, (row) => row.kind === "stage" && !(row.stage_kind === "implement" && row.status !== "finished"));
  const events = await ctx.store.listControlEvents(run.id);
  const causeSeq = cause ? events.findLast((event) => event.stage_run_id === cause.id)?.seq : undefined;
  const rework = events.findLast((event) => event.type === "run.rework");
  if (rework && causeSeq !== undefined && rework.seq > causeSeq) return bounded({ kind: "rework", ...(rework.data as Record<string, unknown>) });
  if (cause?.stage_kind === "checks" && cause.status === "finished" && checksRunFailed(cause.result)) {
    const logged = events.findLast((event) => event.type === "checks.failed" && (event.data as { stageRunId?: unknown } | null)?.stageRunId === cause.id);
    const data = (logged?.data ?? {}) as Record<string, unknown>;
    if (data.source === "ci") return bounded({ kind: "checks_failed", ...data });
    return bounded({ kind: "checks_failed", source: (cause.result as { passed?: unknown }).passed === true ? "ci" : "command", result: cause.result });
  }
  if (cause?.stage_kind !== "implement" || !isPrBlocked(cause.result)) return {};
  const approved = (await ctx.store.listQuestions(run.id)).some((question) => question.stage_run_id === cause.id && question.kind === "approve"
    && typeof question.answer === "string" && isApprovalAnswer(question.answer));
  const result = cause.result as Record<string, unknown>;
  const commits = Object.fromEntries(["summary", "type", "scope", "testsRun", "notes"].filter((key) => key in result).map((key) => [key, result[key]]));
  return approved ? bounded({ kind: "pr_limits_approved", prLimitsApproved: true, result: commits }) : {};
}

/** A finished checks run that failed: its command failed, or CI on its push failed afterwards (`ciFailed`, set by ciFinished). */
export function checksRunFailed(result: unknown): boolean {
  const record = (result && typeof result === "object" ? result : {}) as { passed?: unknown; ciFailed?: unknown };
  return record.passed !== true || record.ciFailed === true;
}

/** The newest thread messages that fit the digest budget, oldest first. */
export async function threadDigest(ctx: CoordinatorContext, threadId: string | null): Promise<string> {
  if (!threadId) return "";
  const thread = await ctx.store.getThread(threadId);
  const total = Number(thread?.next_seq ?? 0);
  const rows = await ctx.store.listMessages(threadId, { afterSeq: Math.max(0, total - 50), limit: 50 });
  const lines: string[] = [];
  let size = 0;
  for (const row of [...rows].reverse()) {
    const line = digestLine(row);
    const bytes = utf8Bytes(line) + 1;
    if (size + bytes > FACTORY_LIMITS.threadDigestBytes - 64) break;
    lines.unshift(line);
    size += bytes;
  }
  return lines.join("\n");
}

export function relayCard(card: FactoryCard | null, run: RunRow): FactoryRelayMessageOf<"stage.dispatch">["card"] {
  return {
    taskId: run.task_id, key: card?.key ?? run.task_key, title: (card?.title ?? run.title).slice(0, 160) || "Untitled",
    description: truncateBytes(card?.description ?? "", 16 * 1024 - 16), url: null, linearIdentifier: null, linearUrl: null,
  };
}

/** The context a stage or respond dispatch can give up to fit the relay limit. */
type FittableDispatch = { threadDigest: string; prior: unknown; card: { description: string } | null };

/** The newest digest lines that fit `maxBytes`. */
function newestLines(digest: string, maxBytes: number): string {
  const lines = digest.split("\n");
  const kept: string[] = [];
  let size = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const bytes = utf8Bytes(lines[index]!) + 1;
    if (size + bytes > maxBytes) break;
    kept.unshift(lines[index]!);
    size += bytes;
  }
  return kept.join("\n");
}

/**
 * Fit the optional context into the relay limit after the required fields:
 * each field is bounded on its own, but a full role, card description and
 * thread digest together can pass 64 KiB. The older thread messages go first,
 * then prior results, then the end of the card description.
 */
export function fitDispatch<T extends FittableDispatch>(message: T, maxBytes = DISPATCH_BYTES): T {
  let fitted = message;
  const over = () => utf8Bytes(JSON.stringify(fitted)) - maxBytes;
  for (let pass = 0; pass < 4 && over() > 0 && fitted.threadDigest.length > 0; pass += 1) {
    fitted = { ...fitted, threadDigest: newestLines(fitted.threadDigest, Math.max(0, utf8Bytes(fitted.threadDigest) - over())) };
  }
  for (let pass = 0; pass < 4 && over() > 0; pass += 1) {
    const priorBytes = utf8Bytes(JSON.stringify(fitted.prior));
    const budget = priorBytes - over() - 128;
    fitted = { ...fitted, prior: budget > 256 ? bounded(fitted.prior as Record<string, unknown>, budget) : { truncated: true } };
    if (budget <= 256) break;
  }
  for (let pass = 0; pass < 4 && over() > 0 && fitted.card && fitted.card.description.length > 0; pass += 1) {
    const card = fitted.card;
    const budget = Math.max(0, utf8Bytes(card.description) - over() - 16);
    fitted = { ...fitted, card: { ...card, description: budget > 0 ? truncateBytes(card.description, budget) : "" } };
  }
  return fitted;
}

/** Build the dispatch for a stage run; null when its role or definition can no longer be served. */
export async function buildStageDispatch(
  ctx: CoordinatorContext,
  input: { run: RunRow; stageRun: StageRunRow; employee: EmployeeRow; def: FactoryDefinition; stage: FactoryStage },
): Promise<FactoryRelayMessageOf<"stage.dispatch"> | null> {
  const { run, stageRun, employee, def, stage } = input;
  const kind = stageRun.stage_kind as DispatchKind;
  let role: { id: string; version: number; content: string } | null = null;
  let harness: FactoryRelayMessageOf<"stage.dispatch">["harness"] = null;
  let model: string | null = null;
  let budgets = { maxStageMinutes: 60, maxCostUsd: 10, maxTurns: 0, stallMinutes: 15 };
  if (kind !== "checks" && stageRun.role_id) {
    const served = await ctx.registry.getRole(stageRun.role_id, stageRun.role_version ?? undefined);
    if (!served) return null;
    role = { id: served.id, version: served.version, content: served.content };
    harness = served.role.harness;
    model = served.role.model;
    budgets = {
      maxStageMinutes: served.role.budgets.maxStageMinutes, maxCostUsd: served.role.budgets.maxCostUsd,
      maxTurns: served.role.maxTurns, stallMinutes: served.role.stallMinutes,
    };
  }
  const card = await ctx.board.getCard(run.task_id);
  const thread = await ctx.store.threadForRun(run.id);
  if (!thread) return null;
  const digest = await threadDigest(ctx, thread.id);
  const prior = await priorFor(ctx, run, stageRun, def);
  const reviewRound = kind === "review" ? Number((prior as { round?: number }).round ?? 1) : undefined;
  const runUrl = ctx.runUrl(run.id);
  return fitDispatch<FactoryRelayMessageOf<"stage.dispatch">>({
    type: "stage.dispatch", stageRunId: stageRun.id, runId: run.id, threadId: thread.id, employeeId: employee.id,
    factoryId: def.id, factoryVersion: run.factory_version, stageId: stageRun.stage_id, stageKind: kind, attempt: stageRun.attempt,
    role, harness, model, accessSource: employee.access_source as "matrix_ai" | "own_login", repo: def.repo, baseRef: def.baseRef,
    branch: run.branch, prNumber: run.pr_number, card: relayCard(card, run), threadDigest: digest, prior, budgets,
    options: {
      ...(kind === "checks" && stage.command ? { command: stage.command } : {}),
      ...(kind === "review" ? { reviewRound: Math.min(reviewRound ?? 1, 10), maxRounds: stage.maxRounds ?? 3 } : {}),
      ...(kind === "implement" ? { pr: def.pr } : {}),
      ...(runUrl ? { runUrl } : {}),
    },
  });
}
