import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { BotSchemaError, bootstrapBotDatabase } from "../../../packages/gateway/src/bots/database.js";
import { BOT_MIGRATIONS, type BotMigration } from "../../../packages/gateway/src/bots/database-migrations.js";
import { createBotInteractionsRepository } from "../../../packages/gateway/src/bots/repositories/interactions.js";
import { createBotTasksRepository } from "../../../packages/gateway/src/bots/repositories/tasks.js";
import { BOT, NOW, OWNER, createBotStateDatabase, insertChat } from "./bot-state-support.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function database(options?: { migrate?: boolean }) {
  const created = await createBotStateDatabase(options);
  cleanups.push(created.destroy);
  return created.db;
}

describe("bot state migrations", () => {
  it("creates every M1 table once and applies nothing on restart", async () => {
    const db = await database({ migrate: false });
    await expect(bootstrapBotDatabase(db)).resolves.toEqual({ applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22] });
    await expect(bootstrapBotDatabase(db)).resolves.toEqual({ applied: [] });
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'bot_%' ORDER BY table_name
    `.execute(db);
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "bot_agent_sessions", "bot_approvals", "bot_chat_bindings", "bot_chatgpt_plan_devices", "bot_connect_requests",
      "bot_execution_bindings", "bot_grants", "bot_interactions", "bot_memory_items", "bot_operations", "bot_provider_authorizations", "bot_resource_grants", "bot_routine_fires", "bot_routines", "bot_schema_migrations", "bot_tasks", "bot_tool_checkpoints",
    ]);
    const recorded = await db.selectFrom("bot_schema_migrations").select(["version", "name"]).execute();
    expect(recorded).toEqual([{ version: 1, name: "bot_state_m1" }, { version: 2, name: "bot_approvals_by_task" }, { version: 3, name: "bot_connect_retry_schedule" }, { version: 4, name: "managed_pi_state" }, { version: 5, name: "bot_provider_connections" }, { version: 6, name: "bot_chatgpt_plan_devices" }, { version: 7, name: "jev_label_grant" }, { version: 8, name: "isolated_chat_phases" }, { version: 9, name: "question_source_run" }, { version: 10, name: "bot_question_threads_bridge" }, { version: 11, name: "bot_routines" }, { version: 12, name: "routine_cli_preferences" }, { version: 13, name: "routine_cli_sources" }, { version: 14, name: "routine_cli_requests" }, { version: 15, name: "routine_cli_proposals" }, { version: 16, name: "routine_chat_origin" }, { version: 17, name: "routine_direct_chat" }, { version: 18, name: "bot_chat_binding_history_index" }, { version: 19, name: "slack_summary_rules" }, { version: 20, name: "bot_resource_grants" }, { version: 21, name: "slack_summary_rule_drafts" }, { version: 22, name: "slack_workspace_summary_rules" }]);
  });

  it("upgrades an existing v6 database without granting label access to old accounts", async () => {
    const db = await database({ migrate: false });
    await bootstrapBotDatabase(db, BOT_MIGRATIONS.slice(0, 6));
    const { createBotGrantsRepository } = await import("../../../packages/gateway/src/bots/repositories/grants.js");
    const repo = createBotGrantsRepository(db);
    const account = { ownerId: OWNER, botId: BOT, service: "gmail", connectionId: "conn_migration", accountLabel: "Work", audience: "direct", grantedByActorId: OWNER, now: NOW };
    await repo.grant({ ...account, effects: ["read", "write"] });
    await expect(bootstrapBotDatabase(db)).resolves.toEqual({ applied: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22] });
    await expect(repo.findUsable({ ...account, effect: "label" })).resolves.toBeUndefined();
    const created = await repo.grant({ ...account, connectionId: "conn_new", effects: ["read", "label"] });
    expect(created.grant.effects).toEqual(["read", "label"]);
  });

  it("runs versions in order, one transaction each, so a failure keeps earlier versions", async () => {
    const db = await database({ migrate: false });
    const failing: BotMigration[] = [
      ...BOT_MIGRATIONS,
      {
        version: BOT_MIGRATIONS.length + 1,
        name: "broken",
        up: async (trx) => {
          await sql`CREATE TABLE bot_half_applied (id INTEGER)`.execute(trx);
          throw new Error("boom");
        },
      },
    ];
    await expect(bootstrapBotDatabase(db, failing)).rejects.toThrow("boom");
    const versions = await db.selectFrom("bot_schema_migrations").select("version").execute();
    expect(versions).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }, { version: 18 }, { version: 19 }, { version: 20 }, { version: 21 }, { version: 22 }]);
    const half = await sql<{ n: number }>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'bot_half_applied'`.execute(db);
    expect(half.rows[0]!.n).toBe(0);
  });

  it("refuses misordered migration lists and a schema from a newer build", async () => {
    const db = await database({ migrate: false });
    await expect(bootstrapBotDatabase(db, [{ ...BOT_MIGRATIONS[0]!, version: 2 }])).rejects.toEqual(new BotSchemaError("invalid_migrations"));
    await bootstrapBotDatabase(db, [...BOT_MIGRATIONS, { version: BOT_MIGRATIONS.length + 1, name: "future", up: async () => undefined }]);
    await expect(bootstrapBotDatabase(db)).rejects.toEqual(new BotSchemaError("newer_schema"));
  });

  it("moves approvals written under v1 onto their interaction's task", async () => {
    const db = await database({ migrate: false });
    await bootstrapBotDatabase(db, [BOT_MIGRATIONS[0]!]);
    await insertChat(db, "chat_migrate1");
    const task = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: "chat_migrate1", now: NOW });
    const { interaction } = await createBotInteractionsRepository(db).create({
      ownerId: OWNER, botId: BOT, chatId: "chat_migrate1", taskId: task.taskId, kind: "approval", payload: { kind: "approval" },
      responderActorId: OWNER, blocking: true, expiresAt: "2026-09-28T12:00:00.000Z", now: NOW,
    });
    await sql`
      INSERT INTO bot_approvals (approval_id, owner_id, bot_id, run_id, tool, args_hash, account, audience, policy_revision, status, expires_at, created_at, updated_at)
      VALUES (${interaction.interactionId}, ${OWNER}, ${BOT}, 'run_v1', 'integration.call', ${"a".repeat(64)}, 'gmail:work', 'direct', 1, 'pending', '2026-09-28T12:00:00Z', ${NOW}, ${NOW})
    `.execute(db);
    await expect(bootstrapBotDatabase(db)).resolves.toEqual({ applied: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22] });
    const [row] = await db.selectFrom("bot_approvals").select(["task_id", "run_id"]).execute();
    expect(row).toEqual({ task_id: task.taskId, run_id: "run_v1" });
  });
});
