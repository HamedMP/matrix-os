/**
 * What a runner does for one dispatched stage run (spec 2730 "Runner" 2-8):
 * prepare the worktree, write the inputs, run the agent (or, for checks, the
 * owner's command), apply the stage specifics, and report `finished` or
 * `failed` with a stable code. Failures inside never escape: every path ends
 * with exactly one terminal event for the stage run.
 */
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import type { TerminalRef } from "@matrix-os/contracts";
import {
  CommitsResultSchema, FactoryError, RespondResultSchema, type CommitsResult, type FactoryErrorCode, type FactoryHarness, type StageEventBody,
} from "@matrix-os/contracts/factory";
import { parseRoleFile } from "../files/parse.js";
import { reviewSummaryComment, runReviewRound } from "../review-executor/executor.js";
import { CHECKS_RESULT_TAIL_BYTES, jsonTailBytes, runChecksCommand } from "./checks.js";
import type { StageOutcome } from "./completion.js";
import { FactoryGitError, type FactoryGit } from "./git.js";
import type { FactoryGithubApi, FactoryGithubTokens } from "./github-api.js";
import { isFactoryHarnessSupported } from "./harness-support.js";
import { resolveFactoryCommandMode } from "./harness-commands.js";
import { finishImplement } from "./implement.js";
import type { FactoryInbox, InboxMessage } from "./inbox.js";
import { ensureStageDir, writePrivateFile, writeStageInputs, type StageOutput } from "./stage-inputs.js";
import { failure, readStageToken, runAgentStage, type ActiveStages } from "./stage-runtime.js";
import type { FactoryTerminalPort } from "./terminal-port.js";
import type { FactoryUsageSource } from "./usage.js";

export interface StageExecutorDeps {
  homePath: string;
  inbox: FactoryInbox;
  terminal: FactoryTerminalPort;
  active: ActiveStages;
  git: FactoryGit;
  github: FactoryGithubApi;
  tokens: FactoryGithubTokens;
  usage: FactoryUsageSource | null;
  provisioningClass?: string;
  localMode: boolean;
  supportedHarnesses?: readonly FactoryHarness[];
  /** True while the runner shuts down: stages end without a terminal event, so the next start reattaches them. */
  closing?: () => boolean;
  now?: () => Date;
  monitorOptions?: { pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number };
  log?: (message: string, error?: unknown) => void;
}

/** Saved beside the inputs so a restarted runner can finish a reattached stage. */
const StageStateSchema = z.object({
  cwd: z.string().max(4096),
  branch: z.string().max(200).nullable(),
  startSha: z.string().max(64).nullable(),
  remoteSha: z.string().max(64).nullable(),
  startedAt: z.string().max(40),
}).strict();
type StageState = z.infer<typeof StageStateSchema>;

const RESPOND_BUDGETS = { maxTurns: 1, stallMinutes: 2 };

function outputFor(message: InboxMessage): StageOutput {
  if (message.type === "respond.dispatch") return "respond";
  return message.stageKind === "review" ? "findings" : "commits";
}

function codeFrom(error: unknown): FactoryErrorCode {
  if (error instanceof FactoryError) return error.code;
  if (error instanceof FactoryGitError) return "github_unavailable";
  return "internal_error";
}

export async function readStageState(stageDir: string): Promise<StageState | null> {
  try {
    const parsed = StageStateSchema.safeParse(JSON.parse(await readFile(join(stageDir, "state.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The pushed change's result when this dispatch only opens an approved over-limit PR. */
export function approvedPrOpen(message: Extract<InboxMessage, { type: "stage.dispatch" }>): CommitsResult | null {
  const prior = message.prior as { prLimitsApproved?: unknown; result?: unknown } | null;
  if (!prior || prior.prLimitsApproved !== true || message.prNumber !== null || message.branch === null) return null;
  const parsed = CommitsResultSchema.safeParse(prior.result);
  return parsed.success ? parsed.data : { summary: message.card.title || "Change", testsRun: [] };
}

export function createStageExecutor(deps: StageExecutorDeps) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string, error?: unknown) => console.warn(`[factory-runner] ${message}`, error instanceof Error ? error.name : ""));

  const emit = (stageRunId: string) => (event: StageEventBody) => deps.inbox.emit(stageRunId, event);

  /** Where an agent works: the run's worktree, or a scratch folder for a respond step without a repo. */
  async function prepare(message: InboxMessage): Promise<StageState> {
    if (message.repo) {
      const purpose = message.type === "stage.dispatch" && message.stageKind === "implement" ? "push" : "read";
      const token = await deps.tokens.get(message.repo, purpose);
      const worktree = await deps.git.prepareWorktree({
        repo: message.repo, runId: message.runId ?? `run_${message.stageRunId.slice(4)}`, title: message.card?.title ?? "reply",
        // A reply carries no factory base: before the run branch exists it starts from the remote default branch.
        branch: message.branch, baseRef: message.type === "stage.dispatch" ? message.baseRef : "HEAD", token: token.token,
      });
      const remoteSha = await deps.git.remoteBranchSha(worktree.path, worktree.branch);
      return { cwd: worktree.path, branch: worktree.branch, startSha: worktree.startSha, remoteSha, startedAt: now().toISOString() };
    }
    const cwd = join(deps.homePath, "factory", "respond", message.stageRunId);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    return { cwd, branch: null, startSha: null, remoteSha: null, startedAt: now().toISOString() };
  }

  async function agent(message: InboxMessage, state: StageState, reattach?: TerminalRef): Promise<StageOutcome> {
    const harness = message.harness;
    if (!harness || !isFactoryHarnessSupported(harness, deps.supportedHarnesses)) return failure("harness_unsupported");
    const mode = resolveFactoryCommandMode({ provisioningClass: deps.provisioningClass, localMode: deps.localMode });
    const role = message.role ? parseRoleFile(message.role.content) : null;
    const output = outputFor(message);
    let stageDir: string;
    let relativeStageDir: string;
    let token: string;
    if (reattach) {
      stageDir = await ensureStageDir(state.cwd, message.stageRunId);
      relativeStageDir = `.matrix/factory/${message.stageRunId}`;
      const saved = await readStageToken(stageDir);
      if (!saved) return failure("runner_restarted", true);
      token = saved;
    } else {
      // A cancel may have arrived while the worktree was being prepared.
      if (!await deps.inbox.isOpen(message.stageRunId)) return failure("cancelled");
      const files = await writeStageInputs({ root: state.cwd, message, output });
      ({ stageDir, relativeStageDir, token } = files);
      await writePrivateFile(join(stageDir, "state.json"), JSON.stringify(state));
    }
    const budgets = message.type === "respond.dispatch"
      ? { maxStageMinutes: message.budgets.maxMinutes, maxCostUsd: message.budgets.maxCostUsd, ...RESPOND_BUDGETS }
      : message.budgets;
    return runAgentStage({
      homePath: deps.homePath, stageRunId: message.stageRunId,
      stageId: message.type === "respond.dispatch" ? "respond" : message.stageId,
      roleId: message.role?.id ?? "engineer", roleName: role?.ok ? role.value.name : (message.role?.id ?? "role"),
      harness, model: message.model, mode, accessSource: message.accessSource,
      cwd: state.cwd, stageDir, relativeStageDir, token, output, budgets,
      ...(reattach ? { reattach } : {}), startedAt: new Date(state.startedAt),
    }, {
      terminal: deps.terminal, active: deps.active, usage: deps.usage, emit: emit(message.stageRunId),
      onStarted: async (ref) => {
        if (!await deps.inbox.transition(message.stageRunId, ["received", "running"], { status: "running", terminalRef: `${ref.workspaceId}:${ref.tabId}` })) return false;
        if (!reattach) await deps.inbox.emit(message.stageRunId, { kind: "started", terminalRef: `${ref.workspaceId}:${ref.tabId}` });
        return true;
      },
      ...(deps.monitorOptions ? { monitorOptions: deps.monitorOptions } : {}), ...(deps.closing ? { closing: deps.closing } : {}), now,
    });
  }

  async function implement(message: Extract<InboxMessage, { type: "stage.dispatch" }>, state: StageState, reattach?: TerminalRef) {
    // An approved over-limit change is already pushed: open its PR without running the agent again.
    const approvedOpen = approvedPrOpen(message);
    const outcome = approvedOpen ? { kind: "done" as const, result: approvedOpen } : await agent(message, state, reattach);
    if (outcome.kind === "failed") return outcome;
    if (approvedOpen) {
      // A cancel may have closed the row while the worktree was being prepared.
      if (!await deps.inbox.transition(message.stageRunId, ["received"], { status: "running" })) return failure("cancelled");
      await deps.inbox.emit(message.stageRunId, { kind: "started", terminalRef: null });
    }
    const result = await finishImplement({
      message, result: outcome.result as CommitsResult,
      worktree: { path: state.cwd, branch: state.branch!, startSha: state.startSha!, remoteSha: state.remoteSha },
      git: deps.git, github: deps.github, tokens: deps.tokens,
    });
    for (const event of result.events) await deps.inbox.emit(message.stageRunId, event);
    return result.ok ? { kind: "done" as const, result: result.result } : failure(result.code);
  }

  async function review(message: Extract<InboxMessage, { type: "stage.dispatch" }>, state: StageState, reattach?: TerminalRef) {
    const round = message.options.reviewRound ?? 1;
    const maxRounds = message.options.maxRounds ?? round;
    const harness = message.harness ?? "claude";
    const outcome = await runReviewRound({
      id: message.runId, projectSlug: message.factoryId, worktreeId: message.runId, pr: message.prNumber ?? 1,
      round, maxRounds, reviewer: harness, implementer: harness, worktreePath: state.cwd, sessionId: message.stageRunId,
      runReviewer: async () => {
        const ran = await agent(message, state, reattach);
        if (ran.kind === "failed") return { ok: false, code: ran.code, retryable: ran.retryable };
        return { ok: true, summary: (ran.result as { summary: string }).summary };
      },
    });
    if (!outcome.ok) return failure(outcome.code, outcome.retryable);
    const blocking = outcome.result.findings.filter((finding) => finding.severity === "blocking").length;
    await deps.inbox.emit(message.stageRunId, {
      kind: "review_round", round, findings: outcome.result.findings.length, blocking, summary: outcome.result.summary.slice(0, 4000),
    });
    if (outcome.last && message.prNumber !== null) {
      try {
        const token = await deps.tokens.get(message.repo, "comment");
        const body = reviewSummaryComment({ round, maxRounds, result: outcome.result, ...(message.options.runUrl ? { runUrl: message.options.runUrl } : {}) });
        await deps.github.comment(message.repo, message.prNumber, body, token.token);
      } catch (error: unknown) {
        // The summary is a courtesy; the findings already reached the coordinator.
        log("review summary comment failed", error);
      }
    }
    return { kind: "done" as const, result: outcome.result };
  }

  /** The running checks command (one stage per computer), so cancel and shutdown can stop its process group. */
  let checksRun: { stageRunId: string; controller: AbortController } | null = null;

  async function checks(message: Extract<InboxMessage, { type: "stage.dispatch" }>, state: StageState) {
    const command = message.options.command;
    if (!command) return failure("invalid_request");
    const controller = new AbortController();
    checksRun = { stageRunId: message.stageRunId, controller };
    try {
      // A cancel may have arrived while the worktree was being prepared.
      if (!await deps.inbox.transition(message.stageRunId, ["received"], { status: "running" })) return failure("cancelled");
      await deps.inbox.emit(message.stageRunId, { kind: "started", terminalRef: null });
      if (controller.signal.aborted) return failure(controller.signal.reason as FactoryErrorCode);
      const run = await runChecksCommand({ command, cwd: state.cwd, timeoutMs: message.budgets.maxStageMinutes * 60_000, signal: controller.signal });
      if (controller.signal.aborted) return failure(controller.signal.reason as FactoryErrorCode);
      const stageDir = await ensureStageDir(state.cwd, message.stageRunId);
      await writePrivateFile(join(stageDir, "checks-output.log"), run.tail);
      return {
        kind: "done" as const,
        result: {
          passed: run.exitCode === 0 && !run.timedOut, exitCode: run.exitCode, timedOut: run.timedOut, durationMs: run.durationMs,
          outputTail: jsonTailBytes(run.tail, CHECKS_RESULT_TAIL_BYTES),
        },
      };
    } finally {
      if (checksRun?.controller === controller) checksRun = null;
    }
  }

  /** Stop a running checks command (`stageRunId` null: any, on shutdown). True when one was running. */
  function abortChecks(stageRunId: string | null, reason: FactoryErrorCode): boolean {
    if (!checksRun || (stageRunId !== null && checksRun.stageRunId !== stageRunId)) return false;
    checksRun.controller.abort(reason);
    return true;
  }

  async function respond(message: Extract<InboxMessage, { type: "respond.dispatch" }>, state: StageState, reattach?: TerminalRef) {
    const outcome = await agent(message, state, reattach);
    if (outcome.kind === "failed") return outcome;
    const parsed = RespondResultSchema.safeParse(outcome.result);
    return parsed.success ? { kind: "done" as const, result: parsed.data } : failure("invalid_output");
  }

  /** Run one stage run to its terminal event. `reattach` resumes a live tab after a restart. */
  async function execute(message: InboxMessage, reattach?: { ref: TerminalRef; state: StageState }): Promise<void> {
    let outcome: StageOutcome;
    try {
      const state = reattach?.state ?? await prepare(message);
      if (deps.closing?.()) throw new FactoryError("runner_restarted", 503); // shut down while preparing: start nothing; the next start fails the row
      if (message.type === "respond.dispatch") outcome = await respond(message, state, reattach?.ref);
      else if (message.stageKind === "implement") outcome = await implement(message, state, reattach?.ref);
      else if (message.stageKind === "review") outcome = await review(message, state, reattach?.ref);
      else outcome = await checks(message, state);
    } catch (error: unknown) {
      const code = codeFrom(error);
      if (code === "internal_error") log("stage failed unexpectedly", error);
      outcome = failure(code);
    }
    // Messages held for a tab that never opened (or arrived after it closed) were never typed: the thread delivers them again.
    const untyped = deps.active.release(message.stageRunId);
    if (untyped.length > 0) await deps.inbox.emit(message.stageRunId, { kind: "messages_untyped", messageIds: untyped }).catch((error: unknown) => { log("untyped report failed", error); });
    if (deps.closing?.()) return;
    await deps.inbox.end(
      message.stageRunId, ["received", "running"],
      outcome.kind === "done" ? "finished" : outcome.code === "cancelled" ? "cancelled" : "failed",
      outcome.kind === "done" ? { kind: "finished", result: outcome.result } : { kind: "failed", code: outcome.code, retryable: outcome.retryable },
    );
  }

  return { execute, abortChecks };
}

export type StageExecutor = ReturnType<typeof createStageExecutor>;
