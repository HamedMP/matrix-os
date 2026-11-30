/**
 * Runner events for respond steps (spec 2730 "Talking to employees" 3). A
 * respond step returns a reply and at most one action. The reply is posted to
 * the thread and mirrored where the message was written; the action is applied
 * through the coordinator only when a project member wrote one of the
 * messages in the batch (non-members never trigger commands or actions).
 *
 * The coordinator routes `stage.event` messages whose stage run is a respond
 * step here; events apply once and in order (`last_event_seq`).
 */
import {
  RespondResultSchema, factoryErrorCopy,
  type FactoryCommandName, type FactoryRelayMessageOf, type RespondAction, type ThreadChannel,
} from "@matrix-os/contracts/factory";
import type { MessageRow, StageRunRow, ThreadRow } from "../store/repository.js";
import { notifyAnswered } from "./commands.js";
import type { FactoryThreads } from "./thread-service.js";

type StageEventMessage = FactoryRelayMessageOf<"stage.event">;

export type RespondEventResult =
  | { status: 200; applied: boolean }
  | { status: 404 | 409; code: "not_found" | "revision_conflict" };

const ENDED_STATUSES: readonly string[] = ["finished", "failed", "cancelled"];
const ACTION_COMMANDS: Partial<Record<RespondAction, FactoryCommandName>> = { pause: "pause", resume: "resume", cancel: "stop" };
const BATCH_LIMIT = 30;

export interface RespondEventHandler {
  /** True when the stage run is a respond step this handler owns. */
  owns(stageRunId: string): Promise<boolean>;
  handle(message: StageEventMessage): Promise<RespondEventResult>;
  /** An agent reply during a stage (`stage.event` kind `reply`), posted as the employee. */
  postAgentReply(stage: StageRunRow, body: string, replyTo: string | null): Promise<{ messageId: string } | null>;
}

export function createRespondEventHandler(threads: FactoryThreads, options: { now?: () => Date } = {}): RespondEventHandler {
  const { store, log } = threads.internals;
  const now = options.now ?? (() => new Date());

  async function employeeAuthor(stage: StageRunRow): Promise<{ author: string; authorName: string | null }> {
    if (!stage.employee_id) return { author: "system:factory", authorName: null };
    const employee = await store.getEmployee(stage.employee_id);
    return { author: `employee:${stage.employee_id}`, authorName: employee?.name ?? null };
  }

  /** The step's batch: delivery claims a new batch only after the previous one left `respond_queued`. */
  async function batchOf(thread: ThreadRow): Promise<MessageRow[]> {
    const rows = await store.listMessages(thread.id, { afterSeq: Math.max(0, Number(thread.next_seq) - 1 - 200), limit: 200 });
    return rows.filter((row) => row.agent_delivery === "respond_queued").slice(-BATCH_LIMIT);
  }

  async function applyAction(thread: ThreadRow, batch: MessageRow[], result: { action: RespondAction; answer?: string; questionId?: string }): Promise<void> {
    if (result.action === "none" || !thread.run_id) return;
    const lastMember = batch.filter((message) => message.member).at(-1);
    if (!lastMember) return; // Information only: no action from non-members' text.
    const coordinator = threads.internals.coordinator();
    if (result.action === "answer") {
      if (!result.questionId) return;
      const question = await store.getQuestion(result.questionId);
      // An agent never closes an approval gate: approvals come from a member's /approve.
      if (!question || question.run_id !== thread.run_id || question.kind === "approve") return;
      const answered = await store.answerQuestion(question.id, {
        answer: result.answer ?? lastMember.body, via: lastMember.channel as ThreadChannel, by: lastMember.author,
      });
      if (answered.ok) await notifyAnswered({ store, coordinator: threads.internals.coordinator, log }, answered.question);
      return;
    }
    if (!coordinator) return;
    if (result.action === "rework") {
      const fromGithub = batch.some((message) => message.channel === "github");
      await coordinator.requestRework(thread.run_id, {
        reason: fromGithub ? "pr_comment" : "message",
        messages: batch.filter((message) => message.member).map((message) => ({
          authorName: message.author_name ?? message.author, body: message.body, channel: message.channel as ThreadChannel,
        })),
      });
      return;
    }
    const command = ACTION_COMMANDS[result.action];
    if (command) await coordinator.applyCommand(thread.run_id, command, { actor: lastMember.author, member: true, channel: lastMember.channel as ThreadChannel });
  }

  async function finish(stage: StageRunRow, thread: ThreadRow, raw: unknown): Promise<void> {
    const batch = await batchOf(thread);
    const parsed = RespondResultSchema.safeParse(raw);
    const who = await employeeAuthor(stage);
    const replyTo = batch.at(-1)?.id ?? null;
    if (!parsed.success) {
      await threads.postFactoryMessage(thread.id, factoryErrorCopy("invalid_output"), {
        author: await threads.internals.systemAuthor(thread), sourceId: `respond-invalid:${stage.id}`, replyToMessageId: replyTo,
      });
    } else {
      await threads.postFactoryMessage(thread.id, parsed.data.reply, { ...who, sourceId: `respond:${stage.id}`, replyToMessageId: replyTo });
      try {
        await applyAction(thread, batch, parsed.data);
      } catch (error) {
        log("respond action failed", error);
        await threads.postFactoryMessage(thread.id, factoryErrorCopy("internal_error"), { author: await threads.internals.systemAuthor(thread), sourceId: `respond-action:${stage.id}` });
      }
    }
    await store.setAgentDelivery(batch.map((message) => message.id), ["respond_queued"], "handled");
    threads.internals.kickDelivery(thread.id);
  }

  async function fail(stage: StageRunRow, thread: ThreadRow, retryable: boolean, code: Parameters<typeof factoryErrorCopy>[0]): Promise<void> {
    const batch = await batchOf(thread);
    const ids = batch.map((message) => message.id);
    if (retryable) {
      await store.setAgentDelivery(ids, ["respond_queued"], "pending");
      threads.internals.kickDelivery(thread.id);
      return;
    }
    await store.setAgentDelivery(ids, ["respond_queued"], "handled");
    await threads.postFactoryMessage(thread.id, factoryErrorCopy(code), {
      author: await threads.internals.systemAuthor(thread), sourceId: `respond-failed:${stage.id}`, replyToMessageId: ids.at(-1) ?? null,
    });
  }

  /**
   * A repeated event whose sequence number was already recorded: finish the
   * work a failed or interrupted first attempt left undone. Every step is
   * idempotent (posts dedupe on source id, the batch moves only from
   * `respond_queued`), and a batch already claimed by a newer step on this
   * thread is never touched.
   */
  async function resume(stageRunId: string, message: StageEventMessage): Promise<void> {
    const stage = await store.getStageRun(stageRunId);
    if (!stage?.thread_id) return;
    const thread = await store.getThread(stage.thread_id);
    if (!thread) return;
    const event = message.event;
    if (event.kind === "reply") {
      await threads.postFactoryMessage(thread.id, event.body, { ...(await employeeAuthor(stage)), sourceId: `reply:${stage.id}:${message.seq}`, replyToMessageId: event.replyTo });
      return;
    }
    if (event.kind !== "finished" && event.kind !== "failed") return;
    if (stage.status !== event.kind || (event.kind === "failed" && stage.failure_code !== event.code)) return;
    const newer = stage.employee_id ? await store.activeStageRunForEmployee(stage.employee_id) : undefined;
    if (newer && newer.id !== stage.id && newer.thread_id === thread.id) return;
    if (event.kind === "finished") await finish(stage, thread, stage.result);
    else await fail(stage, thread, event.retryable, event.code);
  }

  return {
    async owns(stageRunId) {
      const stage = await store.getStageRun(stageRunId);
      return stage?.kind === "respond";
    },
    async handle(message) {
      const stage = await store.getStageRun(message.stageRunId);
      if (!stage || stage.kind !== "respond" || !stage.thread_id) return { status: 404, code: "not_found" };
      if (stage.employee_id !== message.employeeId) return { status: 409, code: "revision_conflict" };
      const event = message.event;
      const at = now();
      // A step the delivery sweep already ended (lost, then recovered) is never revived by a late event.
      const ended = ENDED_STATUSES.includes(stage.status);
      const patch = ended ? {} : event.kind === "accepted" ? { status: "accepted" as const }
        : event.kind === "started" ? { status: "running" as const, startedAt: at, terminalRef: event.terminalRef }
          : event.kind === "finished" ? { status: "finished" as const, finishedAt: at, result: event.result }
            : event.kind === "failed" ? { status: "failed" as const, finishedAt: at, failureCode: event.code }
              : {};
      // The sequence number and the usage it carries commit together.
      const applied = await store.transaction(async (tx) => {
        const result = await tx.applyStageEvent(stage.id, message.seq, patch, stage.run_id ? { type: `respond.${event.kind}`, data: {} } : undefined);
        if (result.applied && event.kind === "usage") {
          await tx.addStageUsage(stage.id, {
            inputTokens: event.inputTokens, outputTokens: event.outputTokens, cacheReadTokens: event.cacheReadTokens,
            cacheWriteTokens: event.cacheWriteTokens, costUsd: event.costUsd, costBasis: event.costBasis,
          });
        }
        return result;
      });
      if (!applied.applied) {
        if (applied.reason === "duplicate") {
          await resume(stage.id, message);
          return { status: 200, applied: false };
        }
        return applied.reason === "gap" ? { status: 409, code: "revision_conflict" } : { status: 404, code: "not_found" };
      }
      if (ended) return { status: 200, applied: true };
      const thread = await store.getThread(stage.thread_id);
      if (!thread) return { status: 200, applied: true };
      if (event.kind === "reply") {
        await threads.postFactoryMessage(thread.id, event.body, { ...(await employeeAuthor(stage)), sourceId: `reply:${stage.id}:${message.seq}`, replyToMessageId: event.replyTo });
      } else if (event.kind === "finished") {
        await finish(stage, thread, event.result);
      } else if (event.kind === "failed") {
        await fail(stage, thread, event.retryable, event.code);
      }
      return { status: 200, applied: true };
    },
    async postAgentReply(stage, body, replyTo) {
      if (!stage.thread_id && !stage.run_id) return null;
      const thread = stage.thread_id ? await store.getThread(stage.thread_id) : await store.threadForRun(stage.run_id!);
      if (!thread) return null;
      return threads.postFactoryMessage(thread.id, body, { ...(await employeeAuthor(stage)), replyToMessageId: replyTo });
    },
  };
}
