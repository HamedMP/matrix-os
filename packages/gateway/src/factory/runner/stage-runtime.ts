/**
 * One agent stage in a tab (spec 2730 "Runner" 3, 4, 6, 7): write the derived
 * template, start the tab with the short pointer, then watch it until
 * `matrix-factory done` (or a failure), typing thread messages as they come
 * and reporting usage every minute. The active stage is registered so the
 * local CLI routes and `stage.message` deliveries can reach it; one stage or
 * respond step runs per computer.
 */
import { readFile, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { TerminalRef } from "@matrix-os/contracts";
import {
  FactoryError, type AccessSource, type FactoryErrorCode, type FactoryHarness, type RelayThreadMessage, type StageEventBody,
} from "@matrix-os/contracts/factory";
import { startStageMonitor, type StageMonitor, type StageOutcome } from "./completion.js";
import { stageEnvUnsets } from "./child-env.js";
import { buildStageCommand, factoryTemplateName, renderFactoryTemplate, writeFactoryTemplate, type FactoryCommandMode } from "./harness-commands.js";
import type { MessageLedger } from "./message-ledger.js";
import { createStageMessageQueue, type StageMessageQueue } from "./messages.js";
import { STAGE_TOKEN_FILE, pointerMessage, type StageOutput } from "./stage-inputs.js";
import { FACTORY_STAGE_RUN_LABEL, type FactoryTerminalPort } from "./terminal-port.js";
import { createStageUsageMeter, readReportedUsage, saveReportedUsage, type FactoryUsageSource } from "./usage.js";

const USAGE_EVERY_MS = 60_000;
const MAX_EARLY_MESSAGES = 100;

export interface ActiveStage {
  stageRunId: string;
  token: string;
  stageDir: string;
  output: StageOutput;
  ref: TerminalRef;
  monitor: StageMonitor;
  queue: StageMessageQueue;
}

/** The one active agent stage on this computer, plus messages held while it has no open queue (returned untyped when it ends). */
export function createActiveStages(ledger?: Pick<MessageLedger, "remove">) {
  let active: ActiveStage | null = null;
  const early = new Map<string, RelayThreadMessage[]>(), released = new Set<string>();
  return {
    get: (stageRunId: string) => (active?.stageRunId === stageRunId ? active : null),
    current: () => active,
    set(stage: ActiveStage) {
      active = stage;
      const waiting = early.get(stage.stageRunId);
      early.delete(stage.stageRunId);
      if (waiting?.length && stage.queue.enqueue(waiting) !== "closed") void stage.queue.drain();
    },
    clear(stageRunId: string) { if (active?.stageRunId === stageRunId) active = null; },
    /** A batch is about to be typed: forget it in the crash ledger first, so a restart never reports a typed message as untyped. */
    typing: async (stageRunId: string, messages: readonly RelayThreadMessage[]) => { await ledger?.remove(stageRunId, messages.map((message) => message.messageId)); },
    /** Hold all of `messages` or none: refused once the stage run ended, or when the hold is full (the sender retries). */
    hold(stageRunId: string, messages: readonly RelayThreadMessage[]): "held" | "full" | "ended" {
      if (released.has(stageRunId)) return "ended";
      const list = early.get(stageRunId) ?? [], fresh = messages.filter((message) => !list.some((held) => held.messageId === message.messageId));
      if ((!early.has(stageRunId) && early.size >= 8) || list.length + fresh.length > MAX_EARLY_MESSAGES) return "full";
      early.set(stageRunId, [...list, ...fresh]);
      return "held";
    },
    /** The stage run is ending: no more holds; returns the held ids, which were never typed. */
    release(stageRunId: string): string[] {
      released.add(stageRunId); while (released.size > 32) released.delete(released.values().next().value!);
      const held = early.get(stageRunId) ?? []; early.delete(stageRunId);
      return held.map((message) => message.messageId);
    },
  };
}
export type ActiveStages = ReturnType<typeof createActiveStages>;

export interface AgentStageInput {
  homePath: string;
  stageRunId: string;
  stageId: string;
  roleId: string;
  roleName: string;
  harness: FactoryHarness;
  model: string | null;
  mode: FactoryCommandMode;
  accessSource: AccessSource;
  cwd: string;
  stageDir: string;
  relativeStageDir: string;
  token: string;
  output: StageOutput;
  budgets: { maxStageMinutes: number; maxCostUsd: number; maxTurns: number; stallMinutes: number };
  /** Reattach to this tab instead of starting one (runner restart). */
  reattach?: TerminalRef;
  startedAt?: Date;
}

export interface AgentStageDeps {
  terminal: FactoryTerminalPort;
  active: ActiveStages;
  usage: FactoryUsageSource | null;
  emit: (event: StageEventBody) => Promise<void>;
  /** False when the stage was cancelled while its tab started: the stage then ends as cancelled. */
  onStarted: (ref: TerminalRef) => Promise<boolean>;
  now?: () => Date;
  monitorOptions?: { pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number };
  closing?: () => boolean; // a tab that opens during shutdown is handed to the next start, never watched here
  log?: (message: string) => void;
}

/** A path under the home folder, as terminal tabs take it (owner-home relative). */
export function homeRelative(homePath: string, path: string): string {
  const rel = relative(homePath, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("/")) throw new FactoryError("invalid_request", 400);
  return rel === "" ? "" : rel.split(sep).join("/");
}

export async function readStageToken(stageDir: string): Promise<string | null> {
  try {
    const token = (await readFile(join(stageDir, STAGE_TOKEN_FILE), "utf8")).trim();
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  }
}

export async function runAgentStage(input: AgentStageInput, deps: AgentStageDeps): Promise<StageOutcome> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(`[factory-runner] ${message}`));
  const reported = input.reattach ? await readReportedUsage(input.stageDir) : null;
  let ref: TerminalRef;
  if (input.reattach) {
    ref = input.reattach;
  } else {
    const command = buildStageCommand({ harness: input.harness, model: input.model, mode: input.mode, stageRunId: input.stageRunId, stageDir: input.stageDir, unset: stageEnvUnsets(process.env) });
    const file = await writeFactoryTemplate(input.homePath, input.roleId, input.stageRunId, renderFactoryTemplate({ roleId: input.roleId, stageRunId: input.stageRunId, roleName: input.roleName, command }));
    const started = await deps.terminal.start({
      name: `factory ${input.stageId} ${input.stageRunId.slice(-6)}`,
      cwd: homeRelative(input.homePath, input.cwd),
      template: factoryTemplateName(input.roleId, input.stageRunId),
      task: pointerMessage(input.relativeStageDir),
      labels: { [FACTORY_STAGE_RUN_LABEL]: input.stageRunId },
    }).finally(() => unlink(file).catch((error: unknown) => { // the tab has read it; keep no file per stage
      if ((error as { code?: unknown }).code !== "ENOENT") log(`template cleanup failed: ${error instanceof Error ? error.name : "unknown"}`);
    }));
    ref = started.ref;
    if (!started.firstMessageSent) log("stage first message was not confirmed; the watch nudges if the agent stays idle");
  }

  const monitor = startStageMonitor({
    terminal: deps.terminal, ref,
    maxTurns: input.budgets.maxTurns, stallMinutes: input.budgets.stallMinutes, maxStageMinutes: input.budgets.maxStageMinutes,
    // A reattached stage keeps its original deadline instead of a fresh time budget.
    ...(input.reattach && input.startedAt ? { startedAt: input.startedAt.getTime() } : {}),
    ...deps.monitorOptions,
  });
  const queue = createStageMessageQueue({
    terminal: deps.terminal, ref, onTyping: (messages) => deps.active.typing(input.stageRunId, messages),
    onQueued: (count) => {
      void deps.emit({ kind: "progress", summary: `${count} message(s) are queued for the agent's next idle moment.` }).catch((error: unknown) => {
        log(`queued notice failed: ${error instanceof Error ? error.name : "unknown"}`);
      });
    },
  });
  monitor.onIdle(() => { if (queue.pending() > 0) void queue.drain(); });
  deps.active.set({ stageRunId: input.stageRunId, token: input.token, stageDir: input.stageDir, output: input.output, ref, monitor, queue });
  if (deps.closing?.()) monitor.stop(); // close() ran before this watch existed, so it could not stop it

  const meter = createStageUsageMeter({ source: deps.usage, startedAt: input.startedAt ?? now(), accessSource: input.accessSource, harness: input.harness, reported });
  // One sample at a time: the baseline moves only after its delta is queued (then saved for a reattach).
  let sampling: Promise<void> = Promise.resolve(), overBudget = false;
  const reportUsage = () => (sampling = sampling.then(() => meter.sample(now(), async (delta, total) => {
    if (total.costUsd > input.budgets.maxCostUsd) { overBudget = true; monitor.fail("budget_exceeded"); }
    await deps.emit({ kind: "usage", ...delta });
    await saveReportedUsage(input.stageDir, total).catch((error: unknown) => { log(`usage baseline save failed: ${error instanceof Error ? error.name : "unknown"}`); });
  })).then(() => undefined, (error: unknown) => { log(`usage sample failed: ${error instanceof Error ? error.name : "unknown"}`); }));
  const usageTimer = setInterval(() => { void reportUsage(); }, USAGE_EVERY_MS); usageTimer.unref?.();
  let handoff = false; // only the shutdown handoff (`runner_restarted`) leaves the tab running for the next start to reattach
  try {
    if (!await deps.onStarted(ref)) monitor.fail("cancelled");
    const settled = await monitor.outcome;
    // The final sample reads freshly indexed records, and a stage it finds over its cost budget does not succeed.
    await deps.usage?.refresh?.().catch((error: unknown) => { log(`usage refresh failed: ${error instanceof Error ? error.name : "unknown"}`); });
    await reportUsage();
    const outcome = settled.kind === "done" && overBudget ? failure("budget_exceeded") : settled;
    if (outcome.kind === "failed" && outcome.code === "budget_exceeded") {
      await deps.terminal.interrupt(ref).catch((error: unknown) => { log(`interrupt failed: ${error instanceof Error ? error.name : "unknown"}`); });
    }
    handoff = outcome.kind === "failed" && outcome.code === "runner_restarted";
    return outcome;
  } finally {
    clearInterval(usageTimer);
    const untyped = queue.close(); monitor.stop(); // no-op once settled; ends the watch if onStarted threw
    // Messages accepted for this stage but never typed go back to pending, so the thread delivers them again.
    if (untyped.length > 0) await deps.emit({ kind: "messages_untyped", messageIds: untyped }).catch((error: unknown) => { log(`untyped report failed: ${error instanceof Error ? error.name : "unknown"}`); });
    // Every other end, a thrown error included, ends the tab: no agent keeps working in a worktree a retry may reset.
    if (!handoff) await deps.terminal.terminate(ref).catch((error: unknown) => { log(`tab end failed: ${error instanceof Error ? error.name : "unknown"}`); });
    deps.active.clear(input.stageRunId);
  }
}

export function failure(code: FactoryErrorCode, retryable = false): StageOutcome {
  return { kind: "failed", code, retryable };
}
