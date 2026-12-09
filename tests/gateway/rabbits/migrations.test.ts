import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { HatchDraftListResponseSchema, MATRIX_RABBIT_LOOK, RabbitListResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { BOT_MIGRATIONS } from "../../../packages/gateway/src/bots/database-migrations.js";
import { bootstrapBotDatabase } from "../../../packages/gateway/src/bots/database.js";
import { RABBIT_MIGRATIONS, runRabbitMigrations } from "../../../packages/gateway/src/rabbits/migrations.js";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const profiles = async (h: Harness) => (await sql<{ rabbit_id: string; handle: string; archived_at: Date | null }>`
  SELECT rabbit_id, handle, archived_at FROM rabbit_profiles WHERE owner_id = ${OWNER} ORDER BY created_at, rabbit_id`.execute(h.db)).rows;
const gallery = async (h: Harness) => RabbitListResponseSchema.parse(await (await h.request("/api/rabbits")).json()).rabbits;

async function seedOldProfile(h: Harness, rabbitId: string) {
  await sql`INSERT INTO rabbit_profiles (owner_id, rabbit_id, handle, career, look, created_at, updated_at)
    VALUES (${OWNER}, ${rabbitId}, 'pixel', 'Assistant', ${JSON.stringify(MATRIX_RABBIT_LOOK)}::jsonb, now(), now())`.execute(h.db);
}

describe("rabbit schema ledger", () => {
  it("runs beside BOT_MIGRATIONS without adding a bot version", async () => {
    harness = await createRabbitHarness();
    const bot = await sql<{ version: number; name: string }>`SELECT version, name FROM bot_schema_migrations ORDER BY version`.execute(harness.db);
    expect(bot.rows.map((row) => row.version)).toEqual(BOT_MIGRATIONS.map((migration) => migration.version));
    expect(bot.rows.some((row) => row.name.startsWith("rabbit"))).toBe(false);
    const rabbit = await sql<{ version: number; name: string }>`SELECT version, name FROM rabbit_schema_migrations ORDER BY version`.execute(harness.db);
    expect(rabbit.rows).toEqual(RABBIT_MIGRATIONS.map(({ version, name }) => ({ version, name })));
    expect(await runRabbitMigrations(harness.db as never)).toEqual({ applied: [], mode: "current" });
  });

  it("boots read-compatible when the database holds a newer rabbit version", async () => {
    harness = await createRabbitHarness();
    await sql`INSERT INTO rabbit_schema_migrations (version, name) VALUES (${RABBIT_MIGRATIONS.length + 1}, 'from_a_newer_bundle')`.execute(harness.db);
    expect(await runRabbitMigrations(harness.db as never)).toEqual({ applied: [], mode: "read_compatible" });
    expect((await harness.request("/api/rabbits")).status).toBe(200);
  });

  it("adds the instruction-sync record to existing profiles as empty, bounded columns", async () => {
    // A database from before the record existed, with a profile already in it.
    harness = await createRabbitHarness({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 6)) });
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    // Seeded in SQL: today's gallery reads columns this older schema doesn't have yet.
    await seedOldProfile(harness, pixel.id);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 7))).toEqual({ applied: [7], mode: "current" });
    const rows = await sql<{ rabbit_id: string; character_block_hashes: string[] | null; instructions_pending_revision: string | null }>`
      SELECT rabbit_id, character_block_hashes, instructions_pending_revision FROM rabbit_profiles WHERE owner_id = ${OWNER}`.execute(harness.db);
    expect(rows.rows.map((row) => row.rabbit_id)).toContain(pixel.id);
    // Nothing is pending and nothing is claimed as system-written for a profile that predates the record.
    expect(rows.rows.every((row) => row.character_block_hashes === null && row.instructions_pending_revision === null)).toBe(true);
    const tooMany = Array.from({ length: 9 }, (_, index) => `hash_${index}`);
    await expect(sql`UPDATE rabbit_profiles SET character_block_hashes = ${tooMany}::text[] WHERE owner_id = ${OWNER}`.execute(harness.db)).rejects.toThrow();
    await expect(sql`UPDATE rabbit_profiles SET instructions_pending_revision = 0 WHERE owner_id = ${OWNER}`.execute(harness.db)).rejects.toThrow();
  });

  it("adds the template id to existing hatch drafts as an empty, checked column", async () => {
    // A database from before drafts recorded their template, with a draft already in it.
    harness = await createRabbitHarness({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 7)) });
    await sql`INSERT INTO rabbit_hatch_drafts (owner_id, draft_id, client_request_id, step, source, payload, created_at, updated_at, expires_at)
      VALUES (${OWNER}, 'hdr_0123456789abcdef', 'req_before_template', 'purpose', 'template', '{"purpose":"Review every PR"}'::jsonb, now(), now(), now() + interval '30 days')`.execute(harness.db);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 8))).toEqual({ applied: [8], mode: "current" });
    // The older draft has no template and still reads through the API.
    const drafts = HatchDraftListResponseSchema.parse(await (await harness.request("/api/rabbits/drafts")).json()).drafts;
    expect(drafts.map((draft) => [draft.draftId, draft.templateId, draft.payload.purpose])).toEqual([["hdr_0123456789abcdef", null, "Review every PR"]]);
    await sql`UPDATE rabbit_hatch_drafts SET template_id = 'pr-reviewer' WHERE owner_id = ${OWNER}`.execute(harness.db);
    await expect(sql`UPDATE rabbit_hatch_drafts SET template_id = 'Not A Template' WHERE owner_id = ${OWNER}`.execute(harness.db)).rejects.toThrow();
    await expect(sql`UPDATE rabbit_hatch_drafts SET template_id = ${"a".repeat(49)} WHERE owner_id = ${OWNER}`.execute(harness.db)).rejects.toThrow();
  });

  it("upgrades version 8 profiles with empty bounded work fields and a shared home", async () => {
    harness = await createRabbitHarness({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 8)) });
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await seedOldProfile(harness, pixel.id);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 10))).toEqual({ applied: [9, 10], mode: "current" });
    const rows = await sql`SELECT role, work_identity, home_dedicated, revision
      FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${pixel.id}`.execute(harness.db);
    expect(rows.rows).toEqual([{ role: null, work_identity: null, home_dedicated: false, revision: 1 }]);
    await expect(sql`UPDATE rabbit_profiles SET role = ''`.execute(harness.db)).rejects.toThrow();
    await expect(sql`UPDATE rabbit_profiles SET role = repeat('x', 61)`.execute(harness.db)).rejects.toThrow();
    await expect(sql`UPDATE rabbit_profiles SET work_identity = '[]'::jsonb`.execute(harness.db)).rejects.toThrow();
    await expect(sql`UPDATE rabbit_profiles SET work_identity = jsonb_build_object('slack', repeat('x', 1024))`.execute(harness.db)).rejects.toThrow();
    await expect(sql`UPDATE rabbit_profiles SET home_dedicated = NULL`.execute(harness.db)).rejects.toThrow();
  });

  it("upgrades version 13 profiles with no working hours, a checked column, and a rerun that changes nothing", async () => {
    harness = await createRabbitHarness({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 13)) });
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await seedOldProfile(harness, pixel.id);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 14))).toEqual({ applied: [14], mode: "current" });
    expect(RABBIT_MIGRATIONS[13]).toMatchObject({ version: 14, name: "rabbit_work_hours" });
    const read = () => sql`SELECT work_hours, revision FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${pixel.id}`.execute(harness!.db);
    expect((await read()).rows).toEqual([{ work_hours: null, revision: 1 }]);
    const hours = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz: "Europe/Stockholm" };
    const save = (value: unknown) => sql`UPDATE rabbit_profiles SET work_hours = ${JSON.stringify(value)}::jsonb WHERE owner_id = ${OWNER}`.execute(harness!.db);
    await save(hours);
    for (const bad of [[], { ...hours, tz: 1 }, { ...hours, days: "weekdays" }, { days: hours.days, start: "09:00", tz: hours.tz }, { ...hours, tz: "x".repeat(600) }]) {
      await expect(save(bad)).rejects.toThrow();
    }
    // The ledger makes a second run a no-op; the statement itself is also safe to run again (a restore that lost the ledger row).
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 14))).toEqual({ applied: [], mode: "current" });
    await sql`DELETE FROM rabbit_schema_migrations WHERE version = 14`.execute(harness.db);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 14))).toEqual({ applied: [14], mode: "current" });
    expect((await read()).rows).toEqual([{ work_hours: hours, revision: 1 }]);
  });

  it("indexes a run's tool steps in the order the run detail reads them (Codex r6 P2-1)", async () => {
    harness = await createRabbitHarness({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 10)) });
    const index = () => sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes
      WHERE tablename = 'bot_tool_checkpoints' AND indexname = 'idx_bot_tool_checkpoints_task_steps'`.execute(harness!.db);
    expect((await index()).rows).toEqual([]);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 11))).toEqual({ applied: [11], mode: "current" });
    expect((await index()).rows.map((row) => row.indexdef)).toEqual([
      expect.stringContaining("(owner_id, task_id, created_at, checkpoint_id)"),
    ]);
    // The run-detail lookup can walk the index in order: no scan of other runs' checkpoints, and no sort.
    await sql`SET enable_seqscan = off`.execute(harness.db);
    try {
      const plan = await sql<Record<string, string>>`EXPLAIN SELECT action->>'capability', effect_class, phase, created_at FROM bot_tool_checkpoints
        WHERE owner_id = ${OWNER} AND task_id = 'task_0123456789abcdef' ORDER BY created_at, checkpoint_id LIMIT 101`.execute(harness.db);
      const text = plan.rows.map((row) => Object.values(row)[0]).join("\n");
      expect(text).toContain("idx_bot_tool_checkpoints_task_steps");
      expect(text).not.toMatch(/\bSort\b/);
    } finally { await sql`RESET enable_seqscan`.execute(harness.db); }
    // A bundle that reruns the step, or a database that already has the index, changes nothing.
    await sql`DELETE FROM rabbit_schema_migrations WHERE version = 11`.execute(harness.db);
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 11))).toEqual({ applied: [11], mode: "current" });
    expect((await index()).rows).toHaveLength(1);
    // The bot runner still boots: the index adds no bot schema version.
    await expect(bootstrapBotDatabase(harness.db)).resolves.toEqual({ applied: [] });
  });

  it("adds an explicit organization binding without sharing any legacy rabbit", async () => {
    harness = await createRabbitHarness({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 11)) });
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await gallery(harness);
    expect(RABBIT_MIGRATIONS[11]).toMatchObject({ version: 12, name: "rabbit_organization_binding" });
    expect(await runRabbitMigrations(harness.db as never, RABBIT_MIGRATIONS.slice(0, 12))).toEqual({ applied: [12], mode: "current" });
    const result = await sql`SELECT scope, organization_id FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${pixel.id}`.execute(harness.db);
    expect(result.rows).toEqual([{ scope: "personal", organization_id: null }]);
    await expect(sql`UPDATE rabbit_profiles SET organization_id = 'org_alpha' WHERE rabbit_id = ${pixel.id}`.execute(harness.db)).rejects.toThrow();
  });

  it("lets the bot runner boot after rabbit tables exist (host-bundle rollback)", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    await gallery(harness);
    await expect(bootstrapBotDatabase(harness.db)).resolves.toEqual({ applied: [] });
    expect(await harness.agents.list({ type: "personal", ownerId: OWNER })).toHaveLength(1);
  });
});

describe("backfill from live bots", () => {
  it("creates one profile per live bot plus The rabbit, and rerunning adds nothing", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    await harness.createAgent(OWNER, "Pixel", 2);
    await gallery(harness);
    await gallery(harness);
    const rows = await profiles(harness);
    expect(rows.map((row) => row.handle).sort()).toEqual(["pixel", "pixel-2", "the-rabbit"]);
  });

  it("archives the profile of an archived bot and frees its handle, and restores it on unarchive", async () => {
    harness = await createRabbitHarness();
    const owner = { type: "personal" as const, ownerId: OWNER };
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await gallery(harness);
    const archived = await harness.agents.update(owner, pixel.id, { baseRevision: pixel.revision, archived: true });
    await harness.rabbits.service!.reconcile(OWNER, true);
    expect((await gallery(harness)).map((rabbit) => rabbit.name)).toEqual(["The rabbit"]);
    const second = await harness.createAgent(OWNER, "Pixel", 2);
    await harness.rabbits.service!.reconcile(OWNER, true);
    expect((await gallery(harness)).find((rabbit) => rabbit.rabbitId === second.id)?.handle).toBe("pixel");
    await harness.agents.update(owner, pixel.id, { baseRevision: archived.revision, archived: false });
    await harness.rabbits.service!.reconcile(OWNER, true);
    const restored = (await gallery(harness)).find((rabbit) => rabbit.rabbitId === pixel.id);
    expect(restored?.handle).toBe("pixel-2");
  });
});

describe("status from the task state machine", () => {
  it("derives working, needs you and error from bot tasks", async () => {
    harness = await createRabbitHarness();
    const working = await harness.createAgent(OWNER, "Worker", 1);
    const blocked = await harness.createAgent(OWNER, "Blocked", 2);
    const failed = await harness.createAgent(OWNER, "Failed", 3);
    const task = async (botId: string, n: number, status: string, extra: Record<string, unknown> = {}) => {
      const chatId = `chat_${String(n).padStart(8, "0")}`;
      await insertChat(harness!.db, chatId, OWNER);
      await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, budget, blocked_reason, running_since, created_at, updated_at)
        VALUES (${`task_${String(n).padStart(8, "0")}`}, ${OWNER}, ${botId}, ${chatId}, ${status}, '{}'::jsonb,
          ${(extra.blocked_reason as string) ?? null}, ${status === "running" ? new Date().toISOString() : null}, now(), now())`.execute(harness!.db);
    };
    await task(working.id, 1, "running");
    await task(blocked.id, 2, "blocked", { blocked_reason: "grant_revoked" });
    await task(failed.id, 3, "failed");
    const states = Object.fromEntries((await gallery(harness)).map((rabbit) => [rabbit.name, rabbit.status.state]));
    expect(states).toEqual({ "The rabbit": "idle", Worker: "working", Blocked: "needs_you", Failed: "error" });
  });
});

describe("needs from real interaction and grant rows (FR-14)", () => {
  it("blocks Permissions on a pending approval and scores Access from live grants", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await insertChat(harness.db, "chat_needs0001", OWNER);
    await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, budget, created_at, updated_at)
      VALUES ('task_needs0001', ${OWNER}, ${pixel.id}, 'chat_needs0001', 'waiting_person', '{}'::jsonb, now(), now())`.execute(harness.db);
    await sql`INSERT INTO bot_interactions (interaction_id, owner_id, bot_id, chat_id, task_id, kind, payload, responder_actor_id, blocking, status, expires_at, created_at)
      VALUES ('in_needs00001', ${OWNER}, ${pixel.id}, 'chat_needs0001', 'task_needs0001', 'approval', '{}'::jsonb, ${OWNER}, true, 'pending', now() + interval '1 hour', now())`.execute(harness.db);
    const rabbit = (await gallery(harness)).find((entry) => entry.rabbitId === pixel.id)!;
    expect(rabbit.status.state).toBe("needs_you");
    expect(rabbit.needs?.permissions).toMatchObject({ value: 10, blocking: true });
    expect(rabbit.needs?.access).toMatchObject({ value: null, note: "nothing_connected" });
    expect(rabbit.needs?.budget).toMatchObject({ value: null, note: "no_daily_limit" });
    await sql`UPDATE bot_interactions SET status = 'expired', resolved_at = now() WHERE interaction_id = 'in_needs00001'`.execute(harness.db);
    const after = (await gallery(harness)).find((entry) => entry.rabbitId === pixel.id)!;
    expect(after.needs?.permissions.blocking).toBe(false);
  });
});
