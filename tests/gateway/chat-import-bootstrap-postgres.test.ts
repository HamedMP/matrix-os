import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { bootstrapChatImports } from "../../packages/gateway/src/chat/import-database.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";

it.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)("upgrades the local harness check beside a current schema and survives its teardown", async () => {
  const local = await createRealCollaborationTestDatabase();
  try {
    await bootstrapChatDatabase(local.db);
    const peer = await createRealCollaborationTestDatabase();
    let droppingPeer: Promise<void> | undefined;
    try {
      await bootstrapChatDatabase(peer.db);
      await sql`ALTER TABLE local_chat_import_jobs DROP CONSTRAINT local_chat_import_jobs_harness_check,
        ADD CONSTRAINT local_chat_import_jobs_harness_check CHECK (harness IN ('codex', 'claude'))`.execute(local.db);
      await bootstrapChatImports(local.db);
      const id = randomUUID();
      await sql`INSERT INTO local_chat_import_jobs
        (id, owner_id, harness, source_id, source_hash, raw_size, title, status, object_key, expires_at)
        VALUES (${id}, 'owner', 'gemini', ${id}, 'hash', 1, 'Import', 'creating', ${id}, now())`.execute(local.db);
      droppingPeer = peer.destroy();
      await Promise.all([droppingPeer, bootstrapChatImports(local.db)]);
      expect(await local.db.selectFrom('local_chat_import_jobs').select('harness').where('id', '=', id)
        .executeTakeFirstOrThrow()).toEqual({ harness: 'gemini' });
    } finally { await (droppingPeer ?? peer.destroy()); }
  } finally { await local.destroy(); }
});
