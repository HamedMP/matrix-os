import { sql } from "kysely";
import { expect, it } from "vitest";
import { migrateWhatsApp } from "../../packages/platform/src/database/migrations/whatsapp.js";
import type { PlatformMigrationExecutor } from "../../packages/platform/src/database/migration-types.js";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase } from "../gateway/collaboration-test-support.js";

it("preserves existing approval leases across the migration, an old worker sweep and unlink", async () => {
  const fixture = process.env.MATRIX_TEST_POSTGRES_URL
    ? await createRealCollaborationTestDatabase() : await createCollaborationTestDatabase();
  const db = fixture.db;
  try {
    // Columns present when generation two first wrote these checkpoints.
    await sql`CREATE TABLE whatsapp_jobs (
      id TEXT PRIMARY KEY, sequence BIGSERIAL UNIQUE NOT NULL, sender TEXT NOT NULL, payload TEXT,
      state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, fence TEXT, lease_expires_at DOUBLE PRECISION,
      available_at DOUBLE PRECISION NOT NULL, expires_at DOUBLE PRECISION NOT NULL,
      created_at DOUBLE PRECISION NOT NULL, finished_at DOUBLE PRECISION
    )`.execute(db);
    await sql`INSERT INTO whatsapp_jobs(id,sender,state,payload,fence,lease_expires_at,available_at,expires_at,created_at)
      VALUES ('pending','first','approval_ready','encrypted-pending',NULL,NULL,0,500,0),
        ('inflight','second','approval_sending','encrypted-inflight','send-fence',100,0,500,0)`.execute(db);
    await db.transaction().execute(trx => migrateWhatsApp(trx as unknown as PlatformMigrationExecutor));
    const rows = () => sql`SELECT id,state,worker_state,payload,lease_expires_at,worker_lease_until
      FROM whatsapp_jobs ORDER BY id`.execute(db).then(result => result.rows);
    const expected = [
      { id: "inflight", state: "leased", worker_state: "approval_sending", payload: "encrypted-inflight", lease_expires_at: 500, worker_lease_until: 100 },
      { id: "pending", state: "leased", worker_state: "approval_ready", payload: "encrypted-pending", lease_expires_at: 500, worker_lease_until: null },
    ];
    expect(await rows()).toEqual(expected);
    await sql`UPDATE whatsapp_jobs SET state='ready', fence=NULL, lease_expires_at=NULL
      WHERE state='leased' AND lease_expires_at <= 101`.execute(db);
    expect(await rows()).toEqual(expected);
    await sql`UPDATE whatsapp_jobs SET state='revoked', payload=NULL, fence=NULL, lease_expires_at=NULL
      WHERE sender='second' AND state IN ('ready','leased','sending')`.execute(db);
    await sql`UPDATE whatsapp_jobs SET state='expired', payload=NULL, fence=NULL, lease_expires_at=NULL
      WHERE expires_at <= 500 AND state IN ('ready','leased','sending')`.execute(db);
    expect(await rows()).toEqual(["revoked", "expired"].map((state, index) => ({
      id: expected[index]!.id, state, worker_state: state, payload: null, lease_expires_at: null, worker_lease_until: null,
    })));
  } finally { await fixture.destroy(); }
});
