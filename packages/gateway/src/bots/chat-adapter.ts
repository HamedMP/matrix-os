import { projectBotToolDisplay } from "./tool-event-display.js";
/**
 * The `matrix_bot` canonical Chat adapter (spec 536). It turns a person's
 * message in a bot's direct chat into one bot run, and maps the worker's
 * events onto canonical Chat events: reply text, tool progress, and
 * activity. Model reasoning never reaches Chat. The Pi transcript lives in
 * owner Postgres, so every turn starts from the saved session; the adapter
 * state only records the task and runtime so a lost run can be closed.
 *
 * Runs do not survive a gateway restart: shutdown cancels them, and a run
 * found afterwards is failed, its runtime stopped, and nothing is replayed.
 */
import { createHash } from "node:crypto";
import { BOT_ATTACHMENT_UNAVAILABLE_MESSAGE, BOT_SETTINGS_PROPOSAL_ACTIVITY_ID, BOT_CONNECTION_REQUEST_ACTIVITY_ID, SLACK_RULE_ACTIVITY_LABEL, type BotEvent } from "@matrix-os/contracts";
import { z } from "zod/v4";
import {
  CanonicalProviderRunEventSchema,
  CanonicalProviderRunRecoveryPendingError,
  parseCanonicalProviderRunInput,
  type CanonicalChatProviderAdapter,
  type CanonicalProviderRunEvent,
} from "../chat/provider-adapter.js";
import type { BotTaskOrchestrator, BotTurnResult } from "./task-orchestrator.js";

const MAX_DELTA_CHARS = 4_000;
/**
 * Tool progress and activity events per run. Chat keeps at most 500 run
 * activities; the rest of that room is left for its own terminal records.
 */
export const MAX_BOT_ACTIVITY_EVENTS = 400;
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

const BotChatStateSchema = z.object({
  taskId: z.string().regex(/^task_[A-Za-z0-9_-]{8,64}$/),
  runtimeHandle: z.string().regex(/^runtime_[a-f0-9]{32}$/).optional(),
  executionGeneration: z.string().regex(/^(0|[1-9][0-9]{0,19})$/).optional(),
}).strict();
export type BotChatState = z.infer<typeof BotChatStateSchema>;

const TOOL_LABELS: Record<string, string> = {
  "artifact.read": "Reading a file",
  "artifact.write": "Saving a file",
  "memory.search": "Checking what it remembers",
  "memory.propose": "Noting a preference",
  "interaction.create": "Asking you",
  "integration.inventory": "Checking connected services",
  "integration.call": "Using a connected service",
  "jev.inbox": "Classifying the connected Inbox",
  "integration.describe": "Describing a connected service",
  "mcp.inventory": "Listing MCP servers",
  "mcp.describe": "Describing an MCP tool",
  "mcp.search": "Searching MCP tools",
  "mcp.call": "Using an MCP tool",
};

/** Canonical refs are narrower than model tool IDs; hash anything outside them. */
function safeRef(prefix: string, value: string): string {
  return SAFE_REF.test(value) ? value : `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
}

export function mapBotEvent(event: BotEvent["event"], options: { toolOutputKey?: Buffer } = {}): CanonicalProviderRunEvent[] {
  switch (event.type) {
    case "assistant_delta": {
      const deltas: CanonicalProviderRunEvent[] = [];
      for (let index = 0; index < event.text.length; index += MAX_DELTA_CHARS) {
        deltas.push({ type: "assistant.delta", delta: event.text.slice(index, index + MAX_DELTA_CHARS) });
      }
      return deltas;
    }
    case "tool_progress": {
      const id = safeRef("tool", event.toolCallId);
      const status = event.phase === "started" || event.phase === "updated" ? "running" : event.phase;
      if (event.capability === "bot.settings.propose") return [];
      if (event.capability === "slack.rules") {
        return [{ type: "agent.activity", activityId: id, kind: "phase", label: SLACK_RULE_ACTIVITY_LABEL, status }];
      }
      const label = TOOL_LABELS[event.capability] ?? "Using a tool";
      return projectBotToolDisplay(event, id, label, options.toolOutputKey) ?? [{ type: "tool.progress", toolCallId: id, label, status }];
    }
    case "activity":
      return [{
        type: "agent.activity",
        activityId: safeRef("activity", `activity_${createHash("sha256").update(event.label).digest("hex").slice(0, 24)}`),
        kind: "phase",
        label: event.label,
        status: event.state === "started" ? "running" : event.state,
      }];
  }
}

const FAILURES: Partial<Record<NonNullable<BotTurnResult["blockedReason"]>, { code: "model_unavailable" | "service_unavailable" | "resource_unavailable" | "run_failed"; message: string }>> = {
  model_unavailable: { code: "model_unavailable", message: "No model is available for this bot. Check Agents & providers." },
  funds_unavailable: { code: "service_unavailable", message: "Matrix AI credit is unavailable for this bot right now." },
  capacity_unavailable: { code: "service_unavailable", message: "The bot could not get capacity to run. Try again shortly." },
  root_unavailable: { code: "resource_unavailable", message: "The bot's workspace is unavailable." },
  deadline_reached: { code: "run_failed", message: "The bot reached its time limit for this task." },
  budget_exhausted: { code: "run_failed", message: "The bot reached its action limit for this task." },
};

function completion(result: BotTurnResult,scheduled=false): CanonicalProviderRunEvent {
  if(scheduled && result.status==="uncertain") return {type:"run.completed",outcome:"failed",error:{code:"run_failed",safeMessage:"This routine's result is unknown. Review it before running it again.",retryable:false,recoveryActions:[]}};
  if (result.status === "completed" || result.status === "waiting_person") return { type: "run.completed", outcome: "completed" };
  if (result.status === "cancelled") return { type: "run.completed", outcome: "aborted" };
  const failure = result.inputUnavailable ? { code: "resource_unavailable" as const, message: BOT_ATTACHMENT_UNAVAILABLE_MESSAGE } : (result.blockedReason && FAILURES[result.blockedReason])
    ?? { code: "run_failed" as const, message: "The bot could not finish this request." };
  return {
    type: "run.completed",
    outcome: "failed",
    error: { code: failure.code, safeMessage: failure.message, retryable: !scheduled, recoveryActions: scheduled ? [] : ["retry"] },
  };
}

function messageText(parts: readonly { type: string; text?: string }[]): string {
  return parts.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n\n");
}

export function createMatrixBotChatProviderAdapter(options: {
  toolOutputKey?: Buffer;
  orchestrator: Pick<BotTaskOrchestrator, "start" | "steer" | "cancel" | "abandon">;
  summaries?: Pick<import("../slack/mention-summary.js").SlackMentionSummaries, "prepareRun">;
  stopRuntime(runtimeHandle: string): Promise<void>;
  proposals?: Pick<import("./routine-cli-proposals.js").RoutineCliProposalRuntime, "recover">;
  routines?: Pick<import("./routine-execution.js").BotRoutineExecution,"prepareRun"|"completeRun">;
}): CanonicalChatProviderAdapter<BotChatState> {
  return {
    driverKind: "matrix_bot",
    stateSchemaVersion: 1,
    ...(options.proposals ? { recoveryFailureMode: "pending" as const } : {}),
    parseState: (value) => BotChatStateSchema.parse(value),
    serializeState: (value) => BotChatStateSchema.parse(value),
    async *start(inputValue) {
      const input = parseCanonicalProviderRunInput(inputValue);
      if (input.owner.type !== "personal") throw new Error("Bots run only for a personal owner");
      let scheduled: Awaited<ReturnType<NonNullable<typeof options.routines>["prepareRun"]>>;
      let handle: ReturnType<typeof options.orchestrator.start>;
      try {
        const summary = await options.summaries?.prepareRun(input);
        scheduled = summary ? undefined : await options.routines?.prepareRun(input);
        handle = options.orchestrator.start({
        ownerId: input.owner.ownerId, chatId: input.chatId, runId: input.runId,
        selection: scheduled?.selection??input.selection, text: scheduled?.text??messageText(input.parts), parts: scheduled ? [{type:"text",text:scheduled.text}] : input.parts, signal: input.signal,
        ...(input.context?.botChatSources ? { selectedChats: input.context.botChatSources } : {}),
        ...(scheduled ? {backgroundTaskId:scheduled.backgroundTaskId} : {}),
        ...(summary ? {readonlySummary: true as const} : {}),
        });
      } catch (error: unknown) {
        let finalized: BotTurnResult | void;
        try { finalized = await options.routines?.completeRun(input, { status: "failed" }, { beforeTaskState: true }); }
        catch (settlementError: unknown) {
          console.warn("[bots] Bot start settlement unconfirmed", settlementError instanceof Error ? settlementError.name : "UnknownError");
          if (!scheduled) throw settlementError;
          finalized = { status: "uncertain" };
        }
        if (scheduled || finalized) {
          console.warn("[bots] scheduled Bot start failed", error instanceof Error ? error.name : "UnknownError");
          yield CanonicalProviderRunEventSchema.parse(completion(finalized ?? { status: "failed" }, true));
          return;
        }
        throw error;
      }
      let result: BotTurnResult;
      let drained = false;
      let activities = 0;
      let ownsScheduledTask = false;
      let resultUnconfirmed = false;
      try {
        for await (const item of handle.events) {
          if (item.kind === "broker_activity") {
            yield CanonicalProviderRunEventSchema.parse(item.event);
            if (item.event.type === "bot.draft.proposed") {
              yield CanonicalProviderRunEventSchema.parse({ type: "agent.activity", activityId: BOT_SETTINGS_PROPOSAL_ACTIVITY_ID,
                kind: "phase", label: "Suggested changes", status: "completed" });
            } else if (item.event.type === "bot.connection.requested") {
              yield { type: "agent.activity", activityId: BOT_CONNECTION_REQUEST_ACTIVITY_ID,
                kind: "phase", label: "Connection setup", status: "completed" };
            }
            continue;
          }
          if (item.kind === "state") {
            if(scheduled && item.state.taskId===scheduled.backgroundTaskId) ownsScheduledTask=true;
            yield CanonicalProviderRunEventSchema.parse({ type: "state.updated", state: BotChatStateSchema.parse(item.state) });
            continue;
          }
          for (const event of mapBotEvent(item.event, { toolOutputKey: options.toolOutputKey })) {
            if (event.type === "tool.progress" || event.type === "agent.activity") {
              // Past the budget the reply still streams; further progress is summarized once.
              activities += 1;
              if (activities > MAX_BOT_ACTIVITY_EVENTS) continue;
              if (activities === MAX_BOT_ACTIVITY_EVENTS) {
                yield CanonicalProviderRunEventSchema.parse({
                  type: "agent.activity", activityId: "activity_limit", kind: "phase", label: "More steps were not shown", status: "completed",
                });
                continue;
              }
            }
            yield CanonicalProviderRunEventSchema.parse(event);
          }
        }
        drained = true;
      } catch (error: unknown) {
        if (!scheduled) throw error;
        console.warn("[bots] routine event stream unconfirmed", error instanceof Error ? error.name : "UnknownError");
        resultUnconfirmed = true;
      } finally {
        // A consumer that stopped reading early must not leave the bot running for its whole turn.
        if (!drained) try { await options.orchestrator.cancel(input.runId); }
        catch (error: unknown) {
          if (!scheduled) throw error;
          console.warn("[bots] routine cancellation unconfirmed", error instanceof Error ? error.name : "UnknownError");
          resultUnconfirmed = true;
        }
        result = await handle.result.catch((error: unknown) => {
          console.warn("[bots] bot turn failed:", error instanceof Error ? error.name : "UnknownError");
          return { status: scheduled ? "uncertain" as const : "failed" as const };
        });
        if (resultUnconfirmed) result = { status: "uncertain" };
        if (scheduled) {
          try {
            const finalized = ownsScheduledTask
              ? await options.routines!.completeRun(input, result)
              : await options.routines!.completeRun(input, result, { beforeTaskState: true });
            if (finalized && !resultUnconfirmed) result = finalized;
          } catch (error: unknown) {
            console.warn("[bots] routine settlement unconfirmed", error instanceof Error ? error.name : "UnknownError");
            result = { status: "uncertain" };
          }
        }
      }
      if (options.proposals && !scheduled && result.status === "uncertain") throw new CanonicalProviderRunRecoveryPendingError({
        code: "run_unavailable", safeMessage: "The routine approval result is unknown. Matrix will check it before closing this Run.",
        retryable: false, recoveryActions: [],
      });
      yield CanonicalProviderRunEventSchema.parse(completion(result,Boolean(scheduled)));
    },
    async steer(input) {
      const text = messageText(input.parts) || input.prompt;
      if (!await options.orchestrator.steer(input.runId, text, input.parts)) throw new Error("Bot run is not accepting messages");
    },
    async cancel(input) {
      await options.orchestrator.cancel(input.runId);
    },
    /** A run the previous gateway lost: stop its runtime, fail its task, replay nothing. */
    async recover(input) {
      if (input.owner.type !== "personal") return null;
      if (input.state.runtimeHandle) await options.stopRuntime(input.state.runtimeHandle);
      const task = { ownerId: input.owner.ownerId, runId: input.runId, taskId: input.state.taskId };
      if (await options.proposals?.recover(task)) return { outcome: "completed", messages: [] };
      const recovered = await options.orchestrator.abandon(task);
      return { outcome: recovered === "waiting_person" ? "completed" : "failed", messages: [] };
    },
  };
}
