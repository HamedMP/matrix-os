import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { createCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";

describe("collaboration owner database", () => {
  let fixture: CollaborationTestDatabase;

  beforeEach(async () => {
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  it("adds every collaboration authority and transition table and index idempotently", async () => {
    await bootstrapCollaborationDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);

    const tables = await fixture.db
      .selectFrom("information_schema.tables")
      .select("table_name")
      .where("table_schema", "=", "public")
      .where("table_name", "like", "collaboration_%")
      .execute();

    expect(tables.map((row) => row.table_name).sort()).toEqual([
      "collaboration_app_bindings",
      "collaboration_app_readiness",
      "collaboration_audit",
      "collaboration_cutover_journal",
      "collaboration_cutover_shadow_grants",
      "collaboration_directory_outbox",
      "collaboration_discussion_messages",
      "collaboration_discussion_user_state",
      "collaboration_events",
      "collaboration_execution_policies",
      "collaboration_exports",
      "collaboration_git_operations",
      "collaboration_grant_activations",
      "collaboration_grants",
      "collaboration_layout_node_revisions",
      "collaboration_members",
      "collaboration_operations",
      "collaboration_project_view_states",
      "collaboration_resource_bindings",
      "collaboration_resource_catalog",
      "collaboration_run_bindings",
      "collaboration_run_decisions",
      "collaboration_run_interruptions",
      "collaboration_runtime_identity",
      "collaboration_schema_migrations",
      "collaboration_scopes",
      "collaboration_team_computer_scopes",
      "collaboration_team_computer_shares",
      "collaboration_team_terminal_labels",
      "collaboration_terminal_bindings",
      "collaboration_transitions",
      "collaboration_upload_parts",
      "collaboration_upload_stages",
    ]);

    const indexes = await sql<{ indexname: string }>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND indexname LIKE 'idx_collaboration_%'
    `.execute(fixture.db);
    expect(indexes.rows.map((row) => row.indexname).sort()).toEqual(expect.arrayContaining([
      "idx_collaboration_events_replay",
      "idx_collaboration_discussion_messages",
      "idx_collaboration_exports_expiry",
      "idx_collaboration_invitation_identity",
      "idx_collaboration_layout_nodes",
      "idx_collaboration_outbox_delivery",
      "idx_collaboration_resource_readiness",
      "idx_collaboration_project_view_actor",
      "idx_collaboration_scope_binding",
      "idx_collaboration_transition_in_progress",
      "idx_collaboration_transition_recovery",
    ]));
    expect(indexes.rows.map((row) => row.indexname)).not.toContain("idx_collaboration_resource_lookup");
  });

  it("rolls back the version 3 binding schema when its index migration fails", async () => {
    await sql`CREATE TABLE idx_collaboration_resource_lookup (id INTEGER)`.execute(fixture.db);

    await expect(bootstrapCollaborationDatabase(fixture.db)).rejects.toThrow();

    const bindingTable = await sql<{ count: number }>`
      SELECT count(*)::integer AS count
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'collaboration_resource_bindings'
    `.execute(fixture.db);
    expect(bindingTable.rows).toEqual([{ count: 0 }]);

    const migration = await sql<{ count: number }>`
      SELECT count(*)::integer AS count
      FROM collaboration_schema_migrations
      WHERE version = 3
    `.execute(fixture.db);
    expect(migration.rows).toEqual([{ count: 0 }]);
  });

  it("upgrades an existing canonical Chat schema with immutable attribution fields", async () => {
    await sql`ALTER TABLE chat_messages DROP COLUMN actor_id`.execute(fixture.db);
    await sql`ALTER TABLE chat_messages DROP COLUMN purpose`.execute(fixture.db);
    await bootstrapChatDatabase(fixture.db);

    const columns = await sql<{ column_name: string; is_nullable: string }>`
      SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'chat_messages'
        AND column_name IN ('actor_id', 'purpose')
      ORDER BY column_name
    `.execute(fixture.db);
    expect(columns.rows).toEqual([
      { column_name: "actor_id", is_nullable: "YES" },
      { column_name: "purpose", is_nullable: "NO" },
    ]);

    await expect(sql`
      INSERT INTO collaboration_scopes (
        id, owner_type, owner_id, kind, resource_id, membership_mode,
        lifecycle, authority_runtime_id
      ) VALUES (
        '10000000-0000-4000-8000-000000000001', 'personal', 'owner',
        'chat', 'chat-one', 'inherited', 'shared', 'runtime-one'
      )
    `.execute(fixture.db)).rejects.toThrow();
  });
});
