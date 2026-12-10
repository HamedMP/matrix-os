import { sql, type Kysely } from "kysely";
import { CanonicalChatExecutionRootRefSchema, CanonicalChatIdSchema, CanonicalChatRunIdSchema, CanonicalOwnerScopeSchema,
  type CanonicalChatExecutionRootRef } from "@matrix-os/contracts";
import type { ChatDatabase } from "./database.js";
import type { ChatOwner } from "./records.js";

/** What one owned Chat run says about its native harness session (Copy resume command, Figma L10.2). */
export interface ChatRunResumeSource {
  driverKind: string;
  executionRoot: CanonicalChatExecutionRootRef | null;
  executionRootFingerprint: string | null;
  /** The run's own adapter state; null when the run never recorded one. */
  adapterState: { schemaVersion: number; state: unknown; invalidated: boolean } | null;
}

function parseJson(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

export class ChatResumeFactsRepository {
  constructor(private readonly kysely: Kysely<ChatDatabase>) {}

  /** Owner-scoped: another owner's run, or a run of another Chat, reads as absent. */
  async readRunSource(ownerInput: ChatOwner, input: { chatId: string; runId: string }): Promise<ChatRunResumeSource | null> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const runId = CanonicalChatRunIdSchema.parse(input.runId);
    const row = await this.kysely.selectFrom("chat_runs")
      .innerJoin("chats", "chats.id", "chat_runs.chat_id")
      .leftJoin("chat_run_adapter_state", (join) => join
        .onRef("chat_run_adapter_state.run_id", "=", "chat_runs.id")
        .onRef("chat_run_adapter_state.driver_kind", "=", "chat_runs.driver_kind")
        .onRef("chat_run_adapter_state.instance_id", "=", "chat_runs.instance_id"))
      .select([
        "chat_runs.driver_kind", "chat_runs.execution_root", "chat_runs.execution_root_fingerprint",
        "chat_run_adapter_state.schema_version", "chat_run_adapter_state.state",
        sql<boolean>`chat_run_adapter_state.invalidated_at IS NOT NULL`.as("invalidated"),
      ])
      .where("chats.owner_type", "=", owner.type)
      .where("chats.owner_id", "=", owner.ownerId)
      .where("chats.id", "=", chatId)
      .where("chat_runs.id", "=", runId)
      .executeTakeFirst();
    if (!row) return null;
    const root = row.execution_root === null ? null : CanonicalChatExecutionRootRefSchema.safeParse(parseJson(row.execution_root));
    if (root && !root.success) throw new Error("Stored execution root is invalid");
    return {
      driverKind: row.driver_kind,
      executionRoot: root ? root.data : null,
      executionRootFingerprint: row.execution_root_fingerprint,
      adapterState: row.schema_version === null || row.state === null ? null
        : { schemaVersion: row.schema_version, state: parseJson(row.state), invalidated: row.invalidated === true },
    };
  }
}
