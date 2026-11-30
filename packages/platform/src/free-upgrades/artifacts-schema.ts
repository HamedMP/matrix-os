import { sql, type Generated } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

export interface FreeUpgradeTransferKeysTable {
  upgrade_id: string;
  wrapped_key: string;
  bytes_issued: Generated<number>;
  objects_issued: Generated<number>;
}

export interface FreeUpgradeTransferObjectsTable {
  upgrade_id: string;
  name: string;
  size: number;
  issued_at: string;
}

export async function migrateFreeUpgradeArtifacts(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS free_upgrade_transfer_keys (
      upgrade_id TEXT PRIMARY KEY REFERENCES free_upgrades(id) ON DELETE CASCADE,
      wrapped_key TEXT NOT NULL,
      bytes_issued BIGINT NOT NULL DEFAULT 0,
      objects_issued INTEGER NOT NULL DEFAULT 0
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS free_upgrade_transfer_objects (
      upgrade_id TEXT NOT NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL CHECK (size > 0),
      issued_at TEXT NOT NULL,
      PRIMARY KEY (upgrade_id, name)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_free_upgrade_transfer_issued ON free_upgrade_transfer_objects(issued_at)`.execute(db);
}
