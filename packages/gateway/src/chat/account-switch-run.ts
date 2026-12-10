import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import {
  CanonicalChatExecutionRootRefSchema, CanonicalChatModelSelectionSchema,
  type CanonicalChatExecutionRootRef, type CanonicalChatModelSelection,
} from "@matrix-os/contracts";
import type { ChatDatabase } from "./database.js";
import { parseJson, type ChatOwner } from "./records.js";

/** The admission snapshot of one owner's run: what a mid-task switch may trust about its source. */
export interface ChatSwitchSourceRun {
  chatId: string;
  runId: string;
  turnId: string;
  status: string;
  driverKind: string;
  instanceId: string;
  selection: CanonicalChatModelSelection;
  interactionMode: string;
  permissionMode: string;
  executionRoot: CanonicalChatExecutionRootRef | null;
  accountRef: string | null;
  claudeProfileGeneration: number | null;
  projectId: string | null;
  runtimeSlot: string | null;
}

/** Owner-scoped: another owner's run, or a run of another Chat, reads as absent. */
export async function readChatSwitchSourceRun(db: Kysely<ChatDatabase>, owner: ChatOwner,
  chatId: string, runId: string): Promise<ChatSwitchSourceRun | null> {
  const row = await db.selectFrom("chat_runs").innerJoin("chats", "chats.id", "chat_runs.chat_id")
    .select(["chat_runs.id", "chat_runs.chat_id", "chat_runs.turn_id", "chat_runs.status", "chat_runs.driver_kind",
      "chat_runs.instance_id", "chat_runs.selection", "chat_runs.interaction_mode", "chat_runs.permission_mode",
      "chat_runs.execution_root", "chat_runs.account_ref", "chat_runs.project_id", "chat_runs.runtime_slot",
      "chat_runs.claude_profile_generation"])
    .where("chats.owner_type", "=", owner.type).where("chats.owner_id", "=", owner.ownerId)
    .where("chat_runs.chat_id", "=", chatId).where("chat_runs.id", "=", runId)
    .executeTakeFirst();
  if (!row) return null;
  return {
    chatId: row.chat_id, runId: row.id, turnId: row.turn_id, status: row.status, driverKind: row.driver_kind,
    instanceId: row.instance_id, selection: CanonicalChatModelSelectionSchema.parse(parseJson(row.selection)),
    interactionMode: row.interaction_mode, permissionMode: row.permission_mode,
    executionRoot: row.execution_root === null ? null : CanonicalChatExecutionRootRefSchema.parse(parseJson(row.execution_root)),
    accountRef: row.account_ref, projectId: row.project_id, runtimeSlot: row.runtime_slot,
    claudeProfileGeneration: row.claude_profile_generation,
  };
}

/** RFC 9562 name-based UUID (version 5, SHA-1). */
export function uuidV5(name: string, namespace: string): string {
  const bytes = createHash("sha1").update(Buffer.from(namespace.replaceAll("-", ""), "hex")).update(name, "utf8").digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Namespace of Chat limit events: retries of one run's failure map to one event. */
const CHAT_LIMIT_NAMESPACE = "5b0f3c8e-9a41-4d6e-b2c7-1f84e6a9d035";

export function chatLimitEventId(runId: string, window: string): string {
  return uuidV5(`${runId}:${window}`, CHAT_LIMIT_NAMESPACE);
}

export function chatSessionRef(chatId: string, runId: string): string {
  return `chat:${chatId}/${runId}`;
}

export function parseChatSessionRef(sessionRef: string): { chatId: string; runId: string } | null {
  const match = /^chat:(chat_[A-Za-z0-9_-]{1,128})\/(run_[A-Za-z0-9_-]{1,128})$/.exec(sessionRef);
  return match ? { chatId: match[1]!, runId: match[2]! } : null;
}
