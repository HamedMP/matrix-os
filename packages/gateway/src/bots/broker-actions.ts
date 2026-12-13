import { canonicalJson } from "./repositories/serialization.js";
/**
 * Broker actions for bot workloads (spec 536, contracts/bot-broker-protocol.md).
 * Every frame is authorized by the bot registry: the runtime handle, current
 * generation, and bound run must match. Tool calls are checkpointed
 * `prepared` before dispatch and `observed_complete` or `effect_unknown`
 * after, and are never replayed. Refusals use the allowlisted codes only;
 * details are logged, never returned to the worker.
 */
import { createHash } from "node:crypto";
import { isRoutineCliMutation, ROUTINE_CLI_MANAGED_BROKER_TIMEOUT_MS } from "@matrix-os/contracts/routine-cli";
import {
  BotBrokerRequestSchema,
  BotImageChunkSchema,
  BotRunSpecSchema,
  SHARED_BROWSER_ACTION_DEADLINE_MS,
  type BotEvent,
  type BotImageChunk,
  type BotImageChunkRequest,
  type BotReviewBatchResult,
  type BotRunSpec,
  type BotToolErrorCode,
  type BotToolRequest,
  type BotToolResult,
} from "@matrix-os/contracts";
import { SCOPE_RUNTIME_BOT_HARNESS_VERSION } from "@matrix-os/scope-runtime/bot-profile";
import { ScopeRuntimeBotInferenceRequestSchema } from "@matrix-os/scope-runtime/broker-protocol";
import type { BotEffectClass } from "./database.js";
import { forwardBotInference, type BotInferenceDependencies } from "./broker-inference.js";
import type { BotCheckpointsRepository } from "./repositories/checkpoints.js";
import type { BotSessionsRepository } from "./repositories/sessions.js";
import { BotStateError, withTransaction, type BotExecutor } from "./repositories/shared.js";
import { requireGroupBotAuthority, isManagedPiBinding, type GroupBotAuthorizer, type PiRuntimeBinding, type BotRuntimeRegistry } from "./runtime-registry.js";
import type { ScopeRuntimeHost } from "../scope-runtime-host/index.js";

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
const MAX_TOOL_TIMEOUT_MS = 60_000;
const DELEGATED_ROUTINE_MUTATION_TIMEOUT_MS = 120_000;
const AUTHORIZATION_TIMEOUT_MS = 10_000;
/** Per-run event order entries kept after release; runs still bound are never evicted. */
const MAX_TRACKED_RUNS = 256;

/** A refusal with an allowlisted code, thrown by run sources, event sinks, and tool dispatchers. */
export class BotBrokerActionError extends Error {
  constructor(readonly code: BotToolErrorCode) {
    super(`Bot broker action refused: ${code}`);
    this.name = "BotBrokerActionError";
  }
}

/** Safe tool guidance to deliver only after recording the dispatch as effect_unknown. */
export class BotBrokerToolEffectUnknownError extends Error {
  constructor(readonly result: BotToolResult) {
    super("Bot tool effect is unknown");
    this.name = "BotBrokerToolEffectUnknownError";
  }
}

/** The run the gateway admitted, and its input images. Implemented by the orchestrator (L8). */
export interface BotRunSource {
  loadRunSpec(binding: PiRuntimeBinding, reviewBatch?: number): Promise<BotRunSpec>;
  readImageChunk(binding: PiRuntimeBinding, request: BotImageChunkRequest): Promise<BotImageChunk>;
  saveReviewResult?(binding: PiRuntimeBinding, result: BotReviewBatchResult): Promise<boolean>;
}

/** Receives ordered events for projection into canonical Chat (L8). */
export interface BotEventSink {
  publish(binding: PiRuntimeBinding, event: BotEvent): Promise<void>;
}

/** Concrete tools (artifacts, memory, interactions, integrations) plug in here (L8-L9). */
export interface BotToolDispatcher {
  prepare?(binding: PiRuntimeBinding, request: BotToolRequest, signal: AbortSignal): Promise<void>;
  effectClass(request: BotToolRequest): BotEffectClass;
  dispatch(binding: PiRuntimeBinding, request: BotToolRequest, signal: AbortSignal): Promise<{ result: BotToolResult; outcomeRef?: string }>;
}

function refusal(requestId: string, code: BotToolErrorCode) {
  return { version: 1 as const, requestId, ok: false as const, code };
}

function success(requestId: string, result: unknown) {
  return { version: 1 as const, requestId, ok: true as const, result };
}

function stateCode(error: BotStateError): BotToolErrorCode {
  if (error.code === "revision_conflict") return "stale_generation";
  if (error.code === "too_large" || error.code === "invalid_input") return "invalid_arguments";
  return "unavailable";
}

/**
 * Settles with `work`, or rejects when `signal` aborts first, so a dispatcher
 * that ignores cancellation cannot hold the broker past its timeout.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function createBotBrokerActions(deps: {
  /** The owner database the repositories use; pre-dispatch checkpoint writes share one transaction on it. */
  db: BotExecutor;
  registry: BotRuntimeRegistry;
  authorizeGroup?: GroupBotAuthorizer;
  sessions: BotSessionsRepository;
  managedSessions?: import("../chat/managed-pi-sessions.js").ManagedPiSessionsRepository;
  managedCheckpoints?: import("../chat/managed-pi-checkpoints.js").ManagedPiCheckpointsRepository;
  checkpoints: BotCheckpointsRepository;
  runs: BotRunSource;
  events: BotEventSink;
  tools: BotToolDispatcher;
  /**
   * Rabbit action rules (FR-16) and pause (FR-35). Read twice per tool call: before preflight, so a refused call
   * never asks the owner or writes a checkpoint, and again right before dispatch, so a rule or pause set while an
   * approval was pending still stops the effect.
   */
  actionGate?: {
    assert(binding: PiRuntimeBinding, request: BotToolRequest): Promise<void>;
    /** A paused rabbit takes no model or tool calls; session saves and events still settle. */
    isPaused(binding: PiRuntimeBinding): Promise<boolean>;
  };
  inference: BotInferenceDependencies;
  now?: () => Date;
  toolTimeoutMs?: number;
  /** Test hook; capped at 256. */
  maxTrackedRuns?: number;
}) {
  const now = deps.now ?? (() => new Date());
  const toolTimeoutMs = Math.max(1, Math.min(Math.trunc(deps.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS), MAX_TOOL_TIMEOUT_MS));
  /**
   * Event order per run, least recently used first: the last published `seq`
   * and whether a publish is in flight. Frames arrive on concurrent sockets,
   * so the next `seq` is reserved before publishing and nothing else for the
   * run is accepted until that publish settles.
   */
  interface EventOrder {
    runtimeHandle: string;
    executionGeneration: string;
    lastSeq: number;
    publishing: boolean;
  }
  const eventOrder = new Map<string, EventOrder>();
  const toolCounts = new Map<string, number>(); // live runs <=64; forgetRun/shutdown release entries
  const maxTrackedRuns = Math.max(1, Math.min(Math.trunc(deps.maxTrackedRuns ?? MAX_TRACKED_RUNS), MAX_TRACKED_RUNS));

  /**
   * Evicts runs whose binding was released, least recently used first. A
   * bound run is never evicted: the registry allows at most 64 bindings, so
   * live entries alone keep the map bounded.
   */
  function evictOrders(): void {
    for (const [runId, order] of eventOrder) {
      if (eventOrder.size <= maxTrackedRuns) return;
      if (!deps.registry.lookupRun({ ...order, runId })) eventOrder.delete(runId);
    }
  }

  function trackOrder(runId: string, order: EventOrder): void {
    eventOrder.delete(runId);
    eventOrder.set(runId, order);
    evictOrders();
  }

  async function publishEvent(binding: PiRuntimeBinding, event: BotEvent): Promise<boolean> {
    const order = eventOrder.get(binding.runId) ?? {
      runtimeHandle: binding.runtimeHandle, executionGeneration: binding.executionGeneration, lastSeq: -1, publishing: false,
    };
    // Events must arrive in order with no gaps, starting at 0 for each run.
    if (order.publishing || event.seq !== order.lastSeq + 1) return false;
    order.publishing = true;
    trackOrder(binding.runId, order);
    try {
      await deps.events.publish(binding, event);
      order.lastSeq = event.seq;
    } finally {
      order.publishing = false;
    }
    return true;
  }

  async function reauthorize(binding: PiRuntimeBinding, childSignal?: AbortSignal, finalDelivery = false): Promise<void> {
    if (!isManagedPiBinding(binding) && (binding.requestClass === "background" || binding.readonlySummary)) {
      const signal = AbortSignal.any([deps.inference.lifetime, AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS), ...(childSignal ? [childSignal] : [])]);
      if (signal.aborted || !deps.inference.revalidateBinding
        || !await untilAborted(Promise.resolve(deps.inference.revalidateBinding(binding)), signal)) {
        throw new BotBrokerActionError("not_granted");
      }
    }
    if (!deps.registry.lookupRun(binding)) throw new BotBrokerActionError("stale_generation");
    if (!binding.group) return;
    const runSignal = deps.registry.inferenceSignal(binding);
    if (!runSignal || (!finalDelivery && runSignal.aborted) || childSignal?.aborted) throw new BotBrokerActionError("stale_generation");
    // Inference cancellation retains final event/session authority until release.
    const signal = AbortSignal.any([...(finalDelivery ? [] : [runSignal]), deps.inference.lifetime, AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS), ...(childSignal ? [childSignal] : [])]);
    if (signal.aborted) throw new BotBrokerActionError((!finalDelivery && runSignal.aborted) || childSignal?.aborted ? "stale_generation" : "timeout");
    try {
      await untilAborted(requireGroupBotAuthority({ ownerId: binding.ownerId, chatId: binding.chatId, runId: binding.runId, group: binding.group }, deps.authorizeGroup), signal);
    } catch (error: unknown) {
      if (signal.aborted) throw new BotBrokerActionError((!finalDelivery && runSignal.aborted) || childSignal?.aborted ? "stale_generation" : "timeout");
      console.warn("[bots] group authorization denied:", error instanceof Error ? error.name : "UnknownError");
      throw new BotBrokerActionError("denied");
    }
    if (signal.aborted) throw new BotBrokerActionError((!finalDelivery && runSignal.aborted) || childSignal?.aborted ? "stale_generation" : "timeout");
    if (!deps.registry.lookupRun(binding)) throw new BotBrokerActionError("stale_generation");
  }

  /** The rabbit's pause and rule for this call as they are now; throws the refusal. A no-op without a gate. */
  async function assertRabbitAllows(binding: PiRuntimeBinding, request: BotToolRequest): Promise<void> {
    if (!deps.actionGate) return;
    if (await deps.actionGate.isPaused(binding)) throw new BotBrokerActionError("not_granted");
    await deps.actionGate.assert(binding, request);
  }

  /**
   * The same check at the effect boundary. The owner can deny the action or pause the rabbit while an approval or
   * an authorization is pending, so the answer read before preflight may be stale by now. Every outcome but a pass
   * is a refusal: nothing was dispatched, so the caller settles the checkpoint instead of marking its effect unknown.
   */
  async function assertRabbitStillAllows(binding: PiRuntimeBinding, request: BotToolRequest, signal: AbortSignal, runSignal: AbortSignal): Promise<void> {
    if (!deps.actionGate) return;
    const stopped = () => new BotBrokerActionError(runSignal.aborted ? "stale_generation" : "timeout");
    // Not started once the deadline has passed: its result would have no listener.
    if (signal.aborted) throw stopped();
    try {
      await untilAborted(assertRabbitAllows(binding, request), signal);
    } catch (error: unknown) {
      if (error instanceof BotBrokerActionError) throw error;
      if (signal.aborted) throw stopped();
      console.warn("[bots] rabbit rule recheck failed:", error instanceof Error ? error.name : "UnknownError");
      throw new BotBrokerActionError("unavailable");
    }
  }

  async function runTool(binding: PiRuntimeBinding, request: BotToolRequest, childSignal?: AbortSignal,
    allowRoutineOwnerWait?: () => void): Promise<BotToolResult> {
    // Shared runs cannot reach personal artifacts, memory, or owner-private interactions.
    if (binding.group && !["integration.inventory", "integration.call"].includes(request.capability)) throw new BotBrokerActionError("denied");
    if (!binding.capabilities.includes(request.capability)) throw new BotBrokerActionError("denied");
    const registeredSignal = deps.registry.inferenceSignal(binding);
    if (!registeredSignal || registeredSignal.aborted) throw new BotBrokerActionError("stale_generation");
    const runSignal = childSignal ? AbortSignal.any([registeredSignal, childSignal]) : registeredSignal;
    if (!toolCounts.has(binding.runId) && toolCounts.size >= 64) throw new BotBrokerActionError('budget_exhausted');
    const count = (toolCounts.get(binding.runId) ?? 0) + 1;
    if (count > 60) throw new BotBrokerActionError('budget_exhausted');
    toolCounts.set(binding.runId, count);
    // Checked here so a denied or paused call never asks the owner for approval, and again right before dispatch.
    await assertRabbitAllows(binding, request);
    // Human approval is preflight, before any external-effect checkpoint is dispatched.
    if (deps.tools.prepare) {
      const preflightSignal = AbortSignal.any([runSignal, deps.inference.lifetime, AbortSignal.timeout(10 * 60_000)]);
      try { await untilAborted(deps.tools.prepare(binding, request, preflightSignal), preflightSignal); }
      catch (error: unknown) {
        if (preflightSignal.aborted) throw new BotBrokerActionError(runSignal.aborted ? "stale_generation" : "timeout");
        throw error;
      }
    }
    const effectClass = deps.tools.effectClass(request);
    const argsHash = createHash("sha256").update(canonicalJson(request.args)).digest("hex");
    // Prepared and dispatched commit together; the tool call itself runs outside the transaction.
    const checkpoints = isManagedPiBinding(binding) ? deps.managedCheckpoints : deps.checkpoints;
    if (!checkpoints) throw new BotBrokerActionError("not_granted");
    const id = await withTransaction(deps.db, async (trx) => {
      const fields = { ownerId: binding.ownerId, runId: binding.runId, toolCallId: request.toolCallId,
        action: { capability: request.capability, argsHash }, effectClass, now: now().toISOString() };
      const prepared = isManagedPiBinding(binding)
        ? await deps.managedCheckpoints!.prepare({ ...fields, chatId: binding.chatId }, trx)
        : await deps.checkpoints.prepare({ ...fields, taskId: binding.taskId }, trx);
      // A tool call ID is used once per run; a repeat is never dispatched again.
      if (!prepared.created) throw new BotBrokerActionError("denied");
      const checkpointId = { ownerId: binding.ownerId, checkpointId: prepared.checkpoint.checkpointId };
      await checkpoints.markDispatched({ ...checkpointId, now: now().toISOString() }, trx);
      return checkpointId;
    });
    // The run may have been released while the checkpoint was written; nothing was dispatched.
    if (!deps.registry.lookupRun(binding)) {
      await checkpoints.markObserved({ ...id, now: now().toISOString() });
      throw new BotBrokerActionError("stale_generation");
    }
    // Only the gateway's native child bridge supplies childSignal. Canonical tool frames and reads retain the normal deadline.
    const delegatedRoutineMutation = childSignal !== undefined
      && (request.capability === "routine.propose" || request.capability === "routine.control" && request.args.operation === "control")
      && request.routineRequestId !== undefined;
    const managedOwnerWait = allowRoutineOwnerWait && childSignal && isManagedPiBinding(binding)
      && binding.requestClass === "interactive" && request.capability === "routine.cli" && isRoutineCliMutation(request.args)
      ? allowRoutineOwnerWait : undefined;
    const deadline = request.capability === "jev.inbox" && ["evaluate", "batch_next"].includes(request.args.operation)
      ? 10 * 60_000 : request.capability === "browser.action" ? SHARED_BROWSER_ACTION_DEADLINE_MS : request.capability === "agent.task" || request.capability === "routine.cli" ? 120_000 : request.capability === "github.developer" ? 90_000 : toolTimeoutMs;
    const signal = AbortSignal.any([runSignal, deps.inference.lifetime,
      AbortSignal.timeout(managedOwnerWait ? ROUTINE_CLI_MANAGED_BROKER_TIMEOUT_MS
        : delegatedRoutineMutation ? DELEGATED_ROUTINE_MUTATION_TIMEOUT_MS : deadline)]);
    try {
      await reauthorize(binding, runSignal);
      // Last, with nothing awaited between it and the dispatch call.
      await assertRabbitStillAllows(binding, request, signal, runSignal);
      if (!signal.aborted) managedOwnerWait?.();
      const { result, outcomeRef } = await untilAborted(deps.tools.dispatch(binding, request, signal), signal);
      await checkpoints.markObserved({ ...id, ...(outcomeRef ? { outcomeRef } : {}), now: now().toISOString() });
      return result;
    } catch (error: unknown) {
      // A refusal is decided before any effect; anything else leaves the effect unknown.
      if (error instanceof BotBrokerActionError) {
        await checkpoints.markObserved({ ...id, now: now().toISOString() });
        throw error;
      }
      await checkpoints.markEffectUnknown({ ...id, now: now().toISOString() });
      if (signal.aborted) throw new BotBrokerActionError("timeout");
      if (error instanceof BotBrokerToolEffectUnknownError) return error.result;
      console.warn("[bots] tool dispatch failed:", error instanceof Error ? error.name : "UnknownError");
      throw new BotBrokerActionError("unavailable");
    }
  }

  return {
    /** Fixed native child bridge; every nested tool uses the same admission and durable checkpoint path. */
    async callTool(binding: PiRuntimeBinding, request: BotToolRequest, signal: AbortSignal) {
      if (!deps.registry.lookupRun(binding) || request.capability === 'agent.task') throw new BotBrokerActionError('not_granted');
      return runTool(binding, request, signal);
    },
    /** True when the bot registry owns the frame's runtime handle at this generation. */
    owns: (input: { runtimeHandle: string; executionGeneration: string }) => deps.registry.lookup(input) !== null,
    /**
     * Handles one frame from a bot workload. Returns undefined for a frame
     * that is not a valid bot frame, so the server drops the connection.
     */
    async handleFrame(raw: unknown, transportSignal?: AbortSignal, allowRoutineOwnerWait?: () => void): Promise<Record<string, unknown> | undefined> {
      const action = raw && typeof raw === "object" ? (raw as { action?: unknown }).action : undefined;
      if (typeof action === "string" && action.startsWith("inference.")) {
        const request = ScopeRuntimeBotInferenceRequestSchema.safeParse(raw);
        if (!request.success) return undefined;
        const binding = deps.registry.lookup(request.data);
        if (!binding) return { version: 1, requestId: request.data.requestId, ok: false, error: "action_denied" };
        const registeredSignal = deps.registry.inferenceSignal(binding);
        if (!registeredSignal) return { version: 1, requestId: request.data.requestId, ok: false, error: "action_denied" };
        const runSignal = transportSignal ? AbortSignal.any([registeredSignal, transportSignal]) : registeredSignal;
        return forwardBotInference(request.data, binding, async (modelId) => {
          try { await reauthorize(binding); } catch (error: unknown) {
            if (!(error instanceof BotBrokerActionError)) console.warn("[bots] inference reauthorization failed:", error instanceof Error ? error.name : "UnknownError");
            return { allowed: false };
          }
          try { if (await deps.actionGate?.isPaused(binding)) return { allowed: false }; } catch (error: unknown) {
            console.warn("[bots] rabbit pause check failed:", error instanceof Error ? error.name : "UnknownError");
            return { allowed: false };
          }
          return deps.registry.authorize({
            runtimeHandle: request.data.runtimeHandle,
            executionGeneration: request.data.executionGeneration,
            action: request.data.action,
            modelId,
          });
        }, { ...deps.inference, runSignal });
      }
      const parsed = BotBrokerRequestSchema.safeParse(raw);
      if (!parsed.success) return undefined;
      const request = parsed.data;
      const binding = deps.registry.lookupRun(request);
      if (!binding) return refusal(request.requestId, "stale_generation");
      if (binding.readonlyReviewBatched && request.action !== "bot.run.load" && request.action !== "bot.review.result") {
        return refusal(request.requestId, "denied");
      }
      const setupDraft = isManagedPiBinding(binding) && binding.projectSetupDraft !== undefined;
      const sessions = isManagedPiBinding(binding) ? deps.managedSessions : deps.sessions;
      if (!sessions && !setupDraft) return refusal(request.requestId, "not_granted");
      // Shared evidence is freshly admitted per run; never resume a prior run's
      // source text after that evidence was erased or its audience changed.
      const key = { ownerId: binding.ownerId, ...(!isManagedPiBinding(binding) ? { botId: binding.botId } : {}), chatId: binding.chatId,
        ...(binding.group ? { contextRunId: binding.runId, contextGeneration: createHash("sha256").update(`group:${binding.group.scopeId}:${binding.group.sessionGeneration}:${binding.rootFingerprint}:${binding.runId}`).digest("hex") } : {}) };
      if (binding.group && !binding.group.sessionGeneration && ["bot.session.load", "bot.session.save"].includes(request.action)) return refusal(request.requestId, "denied");
      const reviewActive = () => !transportSignal?.aborted && deps.registry.inferenceSignal(binding)?.aborted === false;
      try {
        await reauthorize(binding, undefined, request.action === "bot.event" || request.action === "bot.session.save");
        switch (request.action) {
          case "bot.run.load": {
            if (request.reviewBatch !== undefined && !binding.readonlyReviewBatched) return refusal(request.requestId, "denied");
            if (binding.readonlyReviewBatched && !reviewActive()) return refusal(request.requestId, "stale_generation");
            const spec = BotRunSpecSchema.parse(await deps.runs.loadRunSpec(binding, request.reviewBatch));
            if (binding.readonlyReviewBatched) {
              if (!reviewActive()) return refusal(request.requestId, "stale_generation");
              if (spec.slackReviewBatch?.index !== (request.reviewBatch ?? 0)) return refusal(request.requestId, "denied");
            } else if (spec.slackReviewBatch) return refusal(request.requestId, "denied");
            return success(request.requestId, spec);
          }
          case "bot.review.result":
            if (!binding.readonlyReviewBatched || !deps.runs.saveReviewResult) return refusal(request.requestId, "denied");
            if (!reviewActive()) return refusal(request.requestId, "stale_generation");
            if (!await deps.runs.saveReviewResult(binding, request.reviewResult)) return refusal(request.requestId, "denied");
            if (!reviewActive()) return refusal(request.requestId, "stale_generation");
            return success(request.requestId, { accepted: true });
          case "bot.input.image":
            return success(request.requestId, BotImageChunkSchema.parse(await deps.runs.readImageChunk(binding, request.image)));
          case "bot.session.load": {
            if (setupDraft || binding.readonlySummary) return success(request.requestId, { revision: 0, messages: [], needsRecompaction: false });
            const snapshot = isManagedPiBinding(binding) ? await deps.managedSessions!.load(key) : await deps.sessions.load({ ...key, botId: binding.botId });
            return success(request.requestId, { revision: snapshot.revision, messages: snapshot.messages, needsRecompaction: snapshot.needsRecompaction });
          }
          case "bot.session.save": {
            if (setupDraft) {
              // This bounded, validated final checkpoint is acknowledged and discarded.
              // Canonical Chat owns the answer; broader managed sessions remain intact.
              if (request.session.baseRevision !== 0) return refusal(request.requestId, "stale_generation");
              if (request.session.compactedThroughSeq !== undefined || request.session.recompactionHandled) return refusal(request.requestId, "invalid_arguments");
              return success(request.requestId, { revision: 1 });
            }
            if (binding.readonlySummary) return success(request.requestId, { revision: request.session.baseRevision + 1 });
            const fields = {
              ...key,
              baseRevision: request.session.baseRevision,
              messages: request.session.messages,
              ...(request.session.compactedThroughSeq !== undefined ? { compactedThroughSeq: request.session.compactedThroughSeq } : {}),
              ...(request.session.recompactionHandled ? { recompactionHandled: true as const } : {}),
              tokenEstimate: Math.ceil(JSON.stringify(request.session.messages).length / 4),
              runtimeVersions: { "@earendil-works/pi-agent-core": SCOPE_RUNTIME_BOT_HARNESS_VERSION },
              now: now().toISOString(),
            };
            const saved = isManagedPiBinding(binding) ? await deps.managedSessions!.save(fields) : await deps.sessions.save({ ...fields, botId: binding.botId });
            return success(request.requestId, { revision: saved.revision });
          }
          case "bot.event":
            if (!await publishEvent(binding, request.event)) return refusal(request.requestId, "invalid_arguments");
            return success(request.requestId, { accepted: true });
          case "bot.tool":
            return success(request.requestId, await runTool(binding, request.tool, transportSignal, allowRoutineOwnerWait));
        }
      } catch (error: unknown) {
        if (error instanceof BotBrokerActionError) return refusal(request.requestId, error.code);
        if (error instanceof BotStateError) return refusal(request.requestId, stateCode(error));
        console.warn("[bots] broker action failed:", error instanceof Error ? error.name : "UnknownError");
        return refusal(request.requestId, "unavailable");
      }
    },
    /** Forget per-run ordering state when a run is released. */
    forgetRun(runId: string): void {
      eventOrder.delete(runId);
      toolCounts.delete(runId);
    },
  };
}

export type BotBrokerActions = ReturnType<typeof createBotBrokerActions>;

/**
 * Registers the bot registry on the scope-runtime host: frames from bot
 * runtimes are handled whole by `actions`; nothing from a bot runtime ever
 * reaches the shared-Chat broker path.
 */
export function registerBotBroker(
  host: Pick<ScopeRuntimeHost, "registerAuthorizer">,
  actions: Pick<BotBrokerActions, "owns" | "handleFrame">,
): () => void {
  return host.registerAuthorizer({
    id: "bots",
    owns: actions.owns,
    authorize: async () => ({ allowed: false }),
    handleFrame: actions.handleFrame,
  });
}
