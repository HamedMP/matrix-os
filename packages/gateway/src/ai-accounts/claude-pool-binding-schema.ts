import { sql, type QueryExecutorProvider } from "kysely";

/** Lives in the owner database. A removed pool member cannot preserve launch authority. */
export async function migrateClaudePoolBindings(db: QueryExecutorProvider): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS ai_claude_pool_bindings (
    owner_id TEXT NOT NULL, machine_id TEXT NOT NULL, runtime_slot TEXT NOT NULL,
    member_id UUID NOT NULL REFERENCES ai_account_pool_members(id) ON DELETE CASCADE,
    instance_id TEXT NOT NULL, account_ref TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('personal_subscription', 'team_seat')),
    principal_fingerprint TEXT NOT NULL CHECK (principal_fingerprint ~ '^[0-9a-f]{64}$'),
    generation INTEGER NOT NULL CHECK (generation > 0),
    revoked BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY (owner_id, machine_id, runtime_slot, instance_id),
    UNIQUE (owner_id, machine_id, runtime_slot, member_id)
  )`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS ai_claude_pool_bindings_active_identity
    ON ai_claude_pool_bindings (owner_id, machine_id, runtime_slot, principal_fingerprint)
    WHERE NOT revoked`.execute(db);
}
