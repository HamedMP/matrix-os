import type { Kysely } from "kysely";
import type { ChatOwner } from "../chat/records.js";
import type { ChatRepository } from "../chat/repository.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import { parseScopeRuntimeChatState, type ScopeRuntimeChatClient } from "./scope-runtime-chat-adapter.js";
import { ScopeRuntimeClientError } from "./scope-runtime-client.js";

/** Recover a stopped run's sandbox through its exact persisted identity, even after the run is terminal. */
export function createSharedChatStopRecovery(options: {
  db: Kysely<OwnerCollaborationDatabase>;
  repository: Pick<ChatRepository, "getAdapterState">;
  client: Pick<ScopeRuntimeChatClient, "stopRuntime">;
}) {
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
    // A provider launch is sequenced after markRunRunning. Only a run that never started needs no physical cleanup.
    if (!run.started_at) return true;
    if (run.driver_kind !== "claude_code" && run.driver_kind !== "codex") return false;
    const stored = await options.repository.getAdapterState(owner, {
      runId, driverKind: run.driver_kind, instanceId: run.instance_id,
    });
    if (stored?.schemaVersion !== 1) return false;
    const { runtimeHandle } = parseScopeRuntimeChatState(stored.state);
    try {
      await options.client.stopRuntime({ runtimeHandle });
      return true;
    } catch (error: unknown) {
      if (error instanceof ScopeRuntimeClientError && error.code === "runtime_not_found") return true;
      throw error;
    }
  };
}
