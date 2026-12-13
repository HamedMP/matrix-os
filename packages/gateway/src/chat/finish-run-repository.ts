import { isProjectSetupInterview } from "./project-setup-interview-context.js";
import { assertPrivateRoutineRun } from "./private-routine-authority.js";
import { lockSlackReviewPublication, slackSummarySourceFooter } from "../slack/summary-source-footer.js";
import { SlackReviewBatchReceiptSchema } from "../slack/review-batches.js";
import { ownerSharedProjection } from "./owner-shared-projection.js";
import { assistantMessageId } from "./assistant-credential-crypto.js";
import { CanonicalChatIdSchema, CanonicalChatMessageSchema, CanonicalOwnerScopeSchema, canonicalAssistantOutputRootId, chatMessageContentParts, type CanonicalChatMessage, type CanonicalChatRun } from "@matrix-os/contracts";
import { sql } from "kysely";
import type { AssistantDeltaDependencies, AssistantDeltaExecutor } from "./assistant-delta-repository.js";
import { ChatConflictError, ChatNotFoundError, ChatRunNotActiveError, ChatBusyError } from "./errors.js";
import { currentRunActivitySeq, jsonb, messageAttribution, messageSearchText, toMessage, toRun, withChatFollowUpSuggestion, type ChatOwner, type ChatOutboxEventType } from "./records.js";
import { ChatRunFailureDiagnosticSchema, type ChatRunFailureDiagnostic } from "./failure-diagnostic.js";
const ACTIVE_RUNS = ["accepted", "running", "waiting_for_approval", "waiting_for_input"] as const;
const encoded = new TextEncoder();
const validateOwner = (owner: ChatOwner) => CanonicalOwnerScopeSchema.parse(owner);
const preview = (message: CanonicalChatMessage) => message.parts.find(part => part.type === "text")?.text.trim().slice(0, 280) || null;

async function insertAssistantMessages(trx: AssistantDeltaExecutor, messages: CanonicalChatMessage[], interview: boolean) {
  await trx.insertInto("chat_messages").values(messages.map(message => ({
    id: message.id, chat_id: message.chatId, seq: message.seq, role: message.role, state: message.state,
    turn_id: message.turnId ?? null, run_id: message.runId ?? null, parts: jsonb(message.parts),
    byte_count: encoded.encode(JSON.stringify(message)).byteLength,
    search_text: interview ? "" : messageSearchText(message),
    ...messageAttribution(message), created_at: message.createdAt,
    ...(message.runId ? { run_activity_seq: currentRunActivitySeq(message.runId) } : {}),
  }))).execute();
}

export async function finishRun(deps: AssistantDeltaDependencies, ownerInput: ChatOwner, input: {
    chatId: string;
    runId: string;
    outcome: "completed" | "failed" | "aborted";
    sharedRequestState?: "interrupted" | "unauthorized" | "unavailable" | "cancelled";
    completedAt: string;
    diagnostic?: ChatRunFailureDiagnostic;
    output?: CanonicalChatMessage;
    followUpSuggestion?: { messageId: string; text: string };
  }, signal?: AbortSignal): Promise<{ run: CanonicalChatRun; transitioned: boolean }> {
    const owner = validateOwner(ownerInput);
    const completedAt = new Date(input.completedAt).toISOString();
    const output = input.output === undefined ? undefined : CanonicalChatMessageSchema.parse({
      ...input.output, parts: chatMessageContentParts(input.output.parts),
    });
    const followUpSuggestion = input.followUpSuggestion && Object.freeze({ ...input.followUpSuggestion });
    input = Object.freeze({ ...input, output, followUpSuggestion, ...(deps.hook && input.diagnostic ? { diagnostic: ChatRunFailureDiagnosticSchema.parse(input.diagnostic) } : {}) });
    const content = async (trx: AssistantDeltaExecutor) => {
      const chat = await deps.selectOwnedChat(trx, owner, CanonicalChatIdSchema.parse(input.chatId), true, input.runId);
      if (!chat) throw new ChatNotFoundError(input.chatId);
      const current = await trx.selectFrom("chat_runs").selectAll()
        .where("id", "=", input.runId).where("chat_id", "=", input.chatId).forUpdate().executeTakeFirst();
      if (!current) throw new ChatNotFoundError(input.chatId);
      if (output) await assertPrivateRoutineRun(trx, owner, input.chatId, input.runId);
      if (!ACTIVE_RUNS.includes(current.status as typeof ACTIVE_RUNS[number])) {
        return { run: toRun(current), transitioned: false };
      }
      const interview = isProjectSetupInterview(current.context_snapshot);
      const expectedState = input.outcome === "completed" ? "committed" : "failed";
      const pendingRows = await trx.selectFrom("chat_messages").selectAll()
        .where("chat_id", "=", input.chatId)
        .where("run_id", "=", input.runId)
        .where("role", "=", "assistant")
        .orderBy("seq")
        .forUpdate()
        .execute();
      const publication = expectedState === "committed"
        ? await lockSlackReviewPublication(trx, owner.ownerId, input.chatId, current.client_request_id) : {};
      if (!publication) throw new ChatConflictError(input.chatId, Number(chat.revision));
      const batchReview = publication.batch;
      if (expectedState === "committed" && (pendingRows.length > 0 || batchReview)) {
        await assertPrivateRoutineRun(trx, owner, input.chatId, input.runId);
      }
      const footer = expectedState === "committed" && (pendingRows.length > 0 || output || batchReview)
        ? await slackSummarySourceFooter(trx, owner.ownerId, input.chatId, current.client_request_id)
        : undefined;
      const hasAssistantText = (message: CanonicalChatMessage) => message.parts.some(part => part.type === "text" && part.text.trim());
      const finalParts = (message: CanonicalChatMessage) => {
        const parts = chatMessageContentParts(message.parts);
        return footer && hasAssistantText(message) ? [...parts, { type: "text" as const, text: footer }] : parts;
      };
      let finalizedOutput: CanonicalChatMessage | undefined;
      let publishedDraft: { messageId: string; text: string } | undefined;
      let insertedCount = 0;
      if (batchReview) {
        if (pendingRows.length > 0 || output) throw new ChatConflictError(input.chatId, Number(chat.revision));
        const latest = await trx.selectFrom("chat_messages").select(({ fn }) => fn.max("seq").as("seq"))
          .where("chat_id", "=", input.chatId).executeTakeFirst();
        const { count, fileCount } = batchReview.plan.batchPlan;
        const baseSeq = Number(latest?.seq ?? 0);
        // Read bounded receipt pages while the source job lock protects them through commit.
        const pageSize = 32;
        for (let offset = 0; offset < count; offset += pageSize) {
          const { rows } = await sql<{ position: number; result: string }>`
            SELECT position, result FROM slack_review_patch_batches WHERE job_id=${batchReview.jobId}
            AND position>=${offset} ORDER BY position LIMIT ${pageSize}`.execute(trx);
          if (rows.length !== Math.min(pageSize, count - offset)) throw new ChatConflictError(input.chatId, Number(chat.revision));
          const messages = rows.map(({ position, result }) => {
            const { text } = SlackReviewBatchReceiptSchema.parse({ index: position, text: result });
            const heading = position === 0 ? `Reviewed all ${fileCount} changed files in ${count} batches.\n\n` : "";
            const source = position === count - 1
              ? `\n\n[Reviewed pull request](${batchReview.plan.url}) · \`${batchReview.plan.head}\`${footer ?? ""}` : "";
            return CanonicalChatMessageSchema.parse({
              id: assistantMessageId(input.runId, `slack-review-${position}`), chatId: input.chatId,
              runId: input.runId, turnId: current.turn_id, role: "assistant", purpose: "assistant", state: "committed",
              seq: baseSeq + position + 1, createdAt: completedAt,
              parts: [{ type: "text", text: `${heading}**Batch ${position + 1}**\n${text}${source}` }],
            });
          });
          await insertAssistantMessages(trx, messages, interview);
          insertedCount += messages.length;
          finalizedOutput = messages.at(-1);
        }
      } else if (pendingRows.length > 0) {
        const pendingMessages = pendingRows.map(toMessage);
        if (pendingMessages.some((pending) => pending.state !== "pending")) {
          throw new ChatConflictError(input.chatId, Number(chat.revision));
        }
        if (output !== undefined && !pendingMessages.some((pending) => (
          output.id === pending.id && output.seq === pending.seq
        ))) {
          throw new ChatConflictError(input.chatId, Number(chat.revision));
        }
        // Matrix AI continuations have their own row but keep their provider
        // reply's root identity. Only attach a draft to the final stored row.
        const finalPending = pendingMessages.at(-1);
        const canStoreDraft = followUpSuggestion && finalPending && expectedState === "committed" && owner.type === "personal"
          && !interview && (finalPending.id === followUpSuggestion.messageId
            || (current.driver_kind === "matrix_pi" && canonicalAssistantOutputRootId(finalPending.id) === followUpSuggestion.messageId))
          && chat.collaboration === null && !await ownerSharedProjection(trx, owner, undefined, input.chatId, chat.project_id);
        const sourceMessage = footer ? pendingMessages.findLast(pending => hasAssistantText(output?.id === pending.id ? output : pending)) : undefined;
        for (const pending of pendingMessages) {
          const message = output?.id === pending.id ? output : pending;
          const finalized = CanonicalChatMessageSchema.parse({
            ...message,
            parts: pending === sourceMessage ? finalParts(message) : chatMessageContentParts(message.parts),
            state: expectedState,
          });
          const projected = canStoreDraft && finalPending.id === pending.id
            ? withChatFollowUpSuggestion(finalized, followUpSuggestion.text) : finalized;
          const part = projected.parts.at(-1);
          if (part?.type === "follow_up_suggestion") publishedDraft = { messageId: finalized.id, text: part.text };
          await trx.updateTable("chat_messages").set({
            state: expectedState,
            parts: jsonb(finalized.parts),
            follow_up_suggestion: part?.type === "follow_up_suggestion" ? part.text : null,
            byte_count: encoded.encode(JSON.stringify(finalized)).byteLength,
            search_text: interview ? "" : messageSearchText(finalized),
          }).where("id", "=", pending.id).execute();
          finalizedOutput = finalized;
        }
      } else if (output !== undefined) {
        if (output.chatId !== input.chatId || output.runId !== input.runId
          || output.turnId !== current.turn_id || output.role !== "assistant"
          || output.state !== expectedState) {
          throw new ChatConflictError(input.chatId, Number(chat.revision));
        }
        const latest = await trx.selectFrom("chat_messages")
          .select(({ fn }) => fn.max("seq").as("seq"))
          .where("chat_id", "=", input.chatId)
          .executeTakeFirst();
        if (output.seq !== Number(latest?.seq ?? 0) + 1) {
          throw new ChatConflictError(input.chatId, Number(chat.revision));
        }
        finalizedOutput = CanonicalChatMessageSchema.parse({ ...output, parts: finalParts(output) });
        await insertAssistantMessages(trx, [finalizedOutput], interview);
        insertedCount = 1;
      }
      const updated = await trx.updateTable("chat_runs").set({
        status: input.outcome,
        outcome: input.outcome,
        started_at: current.started_at ?? completedAt,
        completed_at: completedAt,
        updated_at: completedAt,
      }).where("id", "=", input.runId).where("status", "in", [...ACTIVE_RUNS])
        .returningAll().executeTakeFirst();
      if (!updated) throw new ChatBusyError(input.chatId);
      if (input.sharedRequestState) {
        const sharedRequest = await trx.updateTable("chat_queued_turns").set({
          status: input.sharedRequestState,
          updated_at: completedAt,
        }).where("chat_id", "=", input.chatId)
          .where("claimed_run_id", "=", input.runId)
          .where("collaboration_scope_id", "is not", null)
          .where("status", "=", "claimed")
          .returning("id")
          .executeTakeFirst();
        if (!sharedRequest) throw new ChatConflictError(input.chatId, Number(chat.revision));
      }
      await trx.updateTable("chat_turns").set({ status: input.outcome, updated_at: completedAt })
        .where("id", "=", updated.turn_id).execute();
      const revision = Number(chat.revision) + 1;
      await trx.updateTable("chats").set({
        revision,
        ...(finalizedOutput === undefined ? {} : {
          ...(insertedCount ? { message_count: sql<number>`message_count + ${insertedCount}` } : {}),
          ...(interview ? {} : { last_message_preview: preview(finalizedOutput) }),
        }),
        attention: input.outcome === "failed" ? "failed" : "none",
        updated_at: completedAt,
      }).where("id", "=", input.chatId).execute();
      await deps.appendOutbox(trx, owner, input.chatId, revision, `run.${input.outcome}` as ChatOutboxEventType, {
        runId: input.runId,
        ...(publishedDraft ? { followUpSuggestion: publishedDraft } : {}),
        ...(batchReview ? { refreshDetail: true } : {}),
        ...(input.outcome === "failed" && input.diagnostic
          ? { failureDiagnostic: ChatRunFailureDiagnosticSchema.parse(input.diagnostic) } : {}),
      });
      return { run: toRun(updated), transitioned: true };
    };
  return deps.hook ? deps.hook.writeRun({ owner, chatId: input.chatId, runId: input.runId, ...(output ? { outputMessageId: output.id } : {}) }, deps.transact, content, signal) : deps.transact(content);
}
