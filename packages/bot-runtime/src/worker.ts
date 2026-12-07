import { normalizeContext } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  BOT_IMAGE_CHUNK_CHARS,
  BOT_IMAGE_MAX_BASE64_CHARS,
  BotImageInputSchema,
  BotReviewBatchResultSchema,
  BotWorkerCommandSchema,
  ROUTED_REVIEW_INSTRUCTION,
  SLACK_PR_REVIEW_MAX_INFERENCE_BYTES,
  type BotImageInput,
  type BotRunCommand,
  type BotRunOutcome,
  type BotRunSpec,
  type BotToolErrorCode,
} from "@matrix-os/contracts";
import { ScopeRuntimeBotCommandSchema } from "@matrix-os/scope-runtime";
import { BotBrokerError, type BotWorkerBrokerClient } from "./broker-client.js";
import { completedReviewText, runBotTurn, type BotTurnControl, type RunBotTurnInput } from "./loop.js";
import { BROKER_PLACEHOLDER_KEY, createBridgeModel } from "./providers.js";

/** Enough chunk reads for the largest image, plus one for a short final chunk. */
const MAX_IMAGE_CHUNK_READS = Math.ceil(BOT_IMAGE_MAX_BASE64_CHARS / BOT_IMAGE_CHUNK_CHARS) + 1;

export class BotWorkerError extends Error {
  constructor(readonly code: "busy" | "invalid_command") {
    super(`Bot worker refused the command: ${code}`);
    this.name = "BotWorkerError";
  }
}

export type BotWorkerReply = BotRunOutcome | { acknowledged: boolean };

class BotRunInputError extends Error {
  constructor() {
    super("Bot run input is invalid");
    this.name = "BotRunInputError";
  }
}

/** Reads each image in bounded chunks; a chunk that disagrees with the first one fails the run. */
export async function loadRunImages(broker: BotWorkerBrokerClient, count: number, start = 0): Promise<BotImageInput[]> {
  const images: BotImageInput[] = [];
  for (let index = 0; index < count; index += 1) {
    let data = "";
    let mimeType: BotImageInput["mimeType"] | undefined;
    let totalChars: number | undefined;
    for (let reads = 0; ; reads += 1) {
      if (reads >= MAX_IMAGE_CHUNK_READS) throw new BotRunInputError();
      const chunk = await broker.readImageChunk({ index: start + index, offset: data.length });
      if ((mimeType && chunk.mimeType !== mimeType) || (totalChars !== undefined && chunk.totalChars !== totalChars)) {
        throw new BotRunInputError();
      }
      mimeType = chunk.mimeType;
      totalChars = chunk.totalChars;
      data += chunk.data;
      if (data.length > totalChars) throw new BotRunInputError();
      if (data.length === totalChars) break;
    }
    const image = BotImageInputSchema.safeParse({ mimeType, data });
    if (!image.success) throw new BotRunInputError();
    images.push(image.data);
  }
  return images;
}

export function runCommandFromSpec(runId: string, spec: BotRunSpec, images: readonly BotImageInput[]): BotRunCommand {
  const turn = spec.turn.kind === "prompt"
    ? { kind: "prompt" as const, text: spec.turn.text, ...(images.length > 0 ? { images: [...images] } : {}) }
    : spec.turn;
  const command = BotWorkerCommandSchema.safeParse({
    version: 1,
    kind: "bot.run",
    runId,
    route: spec.route,
    systemPrompt: spec.systemPrompt,
    capabilities: spec.capabilities,
    limits: spec.limits,
    ...(spec.isolatedTurn ? { isolatedTurn: spec.isolatedTurn } : {}),
    ...(spec.selectedChatReference ? { selectedChatReference: spec.selectedChatReference } : {}),
    ...(spec.slackThreadReference ? { slackThreadReference: spec.slackThreadReference } : {}),
    ...(spec.slackReviewReference ? { slackReviewReference: spec.slackReviewReference } : {}),
    ...(spec.slackReviewBatch ? { slackReviewBatch: spec.slackReviewBatch } : {}),
    turn,
  });
  if (!command.success || command.data.kind !== "bot.run") throw new BotRunInputError();
  return command.data;
}

async function loadRunCommand(broker: BotWorkerBrokerClient, runId: string): Promise<BotRunCommand> {
  const spec = await broker.loadRun();
  const imageCount = spec.turn.kind === "prompt" ? spec.turn.imageCount ?? 0 : 0;
  return runCommandFromSpec(runId, spec, await loadRunImages(broker, imageCount));
}

/** Each Gateway-pinned result is acknowledged before the next patch is loaded. */
async function runBatchedReview(input: RunBotTurnInput & {
  broker: BotWorkerBrokerClient;
  signal: AbortSignal;
  now(): number;
}): Promise<BotRunOutcome> {
  const { broker, command, signal } = input;
  const outcome = { runId: command.runId, toolActions: 0 };
  if (signal.aborted) return { ...outcome, status: "cancelled" };
  const firstBatch = command.slackReviewBatch;
  if (!firstBatch || firstBatch.index !== 0 || !broker.saveReviewResult) {
    return { ...outcome, status: "failed", failureCode: "invalid_arguments" };
  }
  try {
    const { provider, model } = input.route ?? createBridgeModel(command.route, input.bridgeOrigin, input.bridgeSocket);
    const pinnedRoute = JSON.stringify(command.route);
    const contextBytes = Math.floor((command.route.contextWindow - command.route.maxOutputTokens) * 2 * 0.8);
    for (let index = 0; index < firstBatch.count; index += 1) {
      signal.throwIfAborted();
      const batch = index === 0 ? command
        : runCommandFromSpec(command.runId, await broker.loadRun(index, signal), []);
      const reference = batch.slackReviewReference;
      if (!reference || batch.slackReviewBatch?.index !== index || batch.slackReviewBatch.count !== firstBatch.count
        || JSON.stringify(batch.route) !== pinnedRoute || batch.systemPrompt !== command.systemPrompt) {
        throw new BotRunInputError();
      }
      signal.throwIfAborted();
      const context = normalizeContext({
        systemPrompt: command.systemPrompt + "\nFor a batch you may cite a supplied evidence marker such as [E1] and its exact file path instead of transcribing the excerpt. Evidence file numbers start at one. Briefly acknowledge batches with only whitespace changes.",
        messages: [{ role: "user", timestamp: input.now(), content: [
          { type: "text", text: ROUTED_REVIEW_INSTRUCTION },
          { type: "text", text: reference },
        ] }],
      });
      if (Buffer.byteLength(JSON.stringify(context)) > Math.min(contextBytes, SLACK_PR_REVIEW_MAX_INFERENCE_BYTES)
        || estimateContextTokens(context.messages).tokens > command.route.contextWindow * 0.8) {
        throw new BotRunInputError();
      }
      const reply = await provider.streamSimple(model, context, {
        signal, apiKey: BROKER_PLACEHOLDER_KEY, maxTokens: command.route.maxOutputTokens, maxRetries: 0,
      }).result();
      signal.throwIfAborted();
      const text = completedReviewText(reply, "batch");
      if (!text) return { ...outcome, status: "failed",
        failureCode: reply.stopReason === "length" ? "budget_exhausted" : "unavailable" };
      const result = BotReviewBatchResultSchema.safeParse({ index, text });
      if (!result.success) return { ...outcome, status: "failed", failureCode: "unavailable" };
      await broker.saveReviewResult(result.data, signal);
    }
    return { ...outcome, status: signal.aborted ? "cancelled" : "completed" };
  } catch (error: unknown) {
    if (signal.aborted) return { ...outcome, status: "cancelled" };
    if (error instanceof BotBrokerError) return { ...outcome, status: "failed", failureCode: error.code };
    if (error instanceof BotRunInputError) return { ...outcome, status: "failed", failureCode: "invalid_arguments" };
    console.warn("[bot-runtime] review batch failed:", error instanceof Error ? error.name : "UnknownError");
    return { ...outcome, status: "failed", failureCode: "unavailable" };
  }
}

interface ActiveRun {
  runId: string;
  controller: AbortController;
  control?: BotTurnControl;
  steering?: boolean;
  done?: Promise<unknown>;
}

/**
 * Handles relayed commands inside one bot workload. One turn runs at a time;
 * steer and cancel target that run only. The worker loads the run itself
 * from the broker, so relayed commands never carry prompt content.
 */
export function createBotWorker(deps: {
  brokerFor(runId: string): BotWorkerBrokerClient;
  bridgeOrigin: string;
  bridgeSocket?: string;
  route?: RunBotTurnInput["route"];
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let active: ActiveRun | undefined;

  async function run(runState: ActiveRun): Promise<BotRunOutcome> {
    const broker = deps.brokerFor(runState.runId);
    let command: BotRunCommand;
    try {
      command = await loadRunCommand(broker, runState.runId);
    } catch (error: unknown) {
      const failureCode: BotToolErrorCode = error instanceof BotBrokerError ? error.code : "invalid_arguments";
      if (!(error instanceof BotBrokerError) && !(error instanceof BotRunInputError)) {
        console.warn("[bot-runtime] run load failed:", error instanceof Error ? error.name : "UnknownError");
      }
      return { runId: runState.runId, status: "failed", failureCode, toolActions: 0 };
    }
    const input = {
      command,
      broker,
      bridgeOrigin: deps.bridgeOrigin,
      ...(deps.bridgeSocket ? { bridgeSocket: deps.bridgeSocket } : {}),
      ...(deps.route ? { route: deps.route } : {}),
      signal: runState.controller.signal,
      now,
    };
    if (command.slackReviewBatch) return runBatchedReview(input);
    return runBotTurn({ ...input, onControl: (control) => { runState.control = control; } });
  }

  return {
    async handle(raw: unknown): Promise<BotWorkerReply> {
      const parsed = ScopeRuntimeBotCommandSchema.safeParse(raw);
      if (!parsed.success) throw new BotWorkerError("invalid_command");
      const command = parsed.data;
      if (command.kind === "bot.run") {
        if (active) throw new BotWorkerError("busy");
        const runState: ActiveRun = { runId: command.runId, controller: new AbortController() };
        active = runState;
        const done = run(runState);
        runState.done = done;
        try {
          return await done;
        } finally {
          active = undefined;
        }
      }
      if (!active || active.runId !== command.runId) return { acknowledged: false };
      if (command.kind === "bot.steer") {
        // Refused once the turn has stopped taking input, so an acknowledged steer is never dropped.
        const current = active;
        if (!current.control || current.controller.signal.aborted || current.steering) return { acknowledged: false };
        current.steering = true;
        try {
          const images = command.imageRange
            ? await loadRunImages(deps.brokerFor(current.runId), command.imageRange.count, command.imageRange.start) : undefined;
          if (active !== current || current.controller.signal.aborted) return { acknowledged: false };
          return { acknowledged: current.control.steer(command.text, images) };
        } finally { current.steering = false; }
      }
      active.controller.abort();
      return { acknowledged: true };
    },
    /** Cancels the active run and waits for its outcome, so the session is saved before exit. */
    async shutdown(): Promise<void> {
      const current = active;
      if (!current) return;
      current.controller.abort();
      await current.done?.catch((error: unknown) => {
        console.warn("[bot-runtime] run ended with an error during shutdown:", error instanceof Error ? error.name : "UnknownError");
      });
    },
    get activeRunId(): string | undefined {
      return active?.runId;
    },
  };
}
