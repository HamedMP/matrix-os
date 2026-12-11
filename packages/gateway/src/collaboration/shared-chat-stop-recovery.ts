import { sql, type Kysely } from "kysely";
import type { ChatOwner } from "../chat/records.js";
import type { ChatRepository } from "../chat/repository.js";
import { createBotStateTransactions } from "../bots/events.js";
import { createBotTasksRepository } from "../bots/repositories/tasks.js";
import { BotChatStateSchema } from "../bots/chat-adapter.js";
import { groupBotScopeHandle } from "../bots/group-scope-handle.js";
import { preventUnsubmittedSharedBotLaunch } from "./shared-bot-hosted-launch.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import {
  assertSharedRuntimeStopped, SharedRuntimeIdentitySchema, sharedChatScopeHandle, type SharedRuntimeIdentity, type SharedRuntimeStopClient,
} from "./shared-runtime-binding.js";

/** Recover a stopped run's sandbox through its exact persisted identity, even after the run is terminal. */
export function createSharedChatStopRecovery(options: {
  db: Kysely<OwnerCollaborationDatabase>;
  repository: Pick<ChatRepository, "getAdapterState" | "withTransaction" | "kysely">;
  client: SharedRuntimeStopClient;
}) {
  const transactBot = createBotStateTransactions(options.repository);
  return async (owner: ChatOwner, scopeId: string, chatId: string, runId: string): Promise<boolean> => {
    const run = await options.db.selectFrom("chat_queued_turns as queued")
      .innerJoin("chat_runs as run", join => join.onRef("run.id", "=", "queued.claimed_run_id").onRef("run.chat_id", "=", "queued.chat_id"))
      .innerJoin("chats as chat", "chat.id", "run.chat_id")
      .select(["run.driver_kind", "run.instance_id", "run.started_at"])
      .where("queued.collaboration_scope_id", "=", scopeId)
      .where("run.id", "=", runId).where("run.chat_id", "=", chatId)
      .where("chat.owner_type", "=", owner.type).where("chat.owner_id", "=", owner.ownerId)
      .executeTakeFirst();
    if (!run) return false;
    const matrixBot = run.driver_kind === "matrix_bot" && owner.type === "personal";
    const launchPrevented = matrixBot && await preventUnsubmittedSharedBotLaunch(options.repository.kysely, { owner, scopeId, chatId, runId });
    // Native adapters sequence provider launch after markRunRunning.
    if (!matrixBot && !run.started_at) return true;
    if (!matrixBot && run.driver_kind !== "claude_code" && run.driver_kind !== "codex") return false;
    const stored = await options.repository.getAdapterState(owner, {
      runId, driverKind: run.driver_kind, instanceId: run.instance_id,
    });
    if (stored && stored.schemaVersion !== 1) return false;

    let scopeHandle: string;
    let known: SharedRuntimeIdentity | undefined;
    let botTaskId: string | undefined;
    if (matrixBot) {
      // The task is assigned to this run before admission. A current or default Bot is not historical evidence.
      const { rows } = await sql<{ bot_id: string; task_id: string }>`
        SELECT bot_id, task_id FROM bot_tasks
        WHERE owner_id = ${owner.ownerId} AND chat_id = ${chatId} AND run_id = ${runId} LIMIT 2
      `.execute(options.db);
      if (rows.length !== 1) return launchPrevented && rows.length === 0;
      const task = rows[0]!;
      botTaskId = task.task_id;
      scopeHandle = groupBotScopeHandle(owner.ownerId, scopeId, chatId, task.bot_id);
      if (stored) {
        const state = BotChatStateSchema.parse(stored.state);
        if (state.taskId !== task.task_id) return false;
        if (state.runtimeHandle || state.executionGeneration) known = SharedRuntimeIdentitySchema.parse({
          runtimeHandle: state.runtimeHandle, executionGeneration: state.executionGeneration,
        });
      }
    } else {
      scopeHandle = sharedChatScopeHandle(scopeId);
      if (stored) known = SharedRuntimeIdentitySchema.parse(stored.state);
    }
    if (!launchPrevented) {
      await assertSharedRuntimeStopped(options.client, { ownerType: owner.type, ownerId: owner.ownerId, scopeHandle, chatId, runId }, known);
    }
    // The durable receipt can be replayed if this independent Bot task write fails.
    if (botTaskId) {
      const taskId = botTaskId;
      await transactBot(owner.ownerId, async (tx) => {
        const tasks = createBotTasksRepository(tx.db);
        const task = await tasks.get({ ownerId: owner.ownerId, taskId }, tx.db);
        if (!task || task.chatId !== chatId || task.runId !== runId || task.status !== "running") return;
        const stopped = await tasks.transition({ ownerId: owner.ownerId, taskId, baseRevision: task.revision,
          to: "failed", now: new Date().toISOString() }, tx.db);
        await tx.publish(chatId, "bot.task.updated", { taskId, chatId, agentId: task.botId, status: stopped.status, revision: stopped.revision });
      });
    }
    return true;
  };
}
