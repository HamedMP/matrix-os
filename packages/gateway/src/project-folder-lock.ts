import { sql, type Kysely } from "kysely";
import { withProjectLock } from "./state-ops.js";

export function createProjectFolderLock(getDatabase: () => Kysely<any> | null | undefined) {
  let initialized: Promise<void> | undefined;
  return async function withFolderLock<T>(key: string, operation: () => Promise<T>): Promise<T | null> {
    const db = getDatabase();
    if (!db) return null;
    initialized ??= db.transaction().execute(async tx => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('project_folder_claims'))`.execute(tx);
      await sql`CREATE TABLE IF NOT EXISTS project_folder_claims (folder_key TEXT PRIMARY KEY)`.execute(tx);
    }).catch((error: unknown) => {
      initialized = undefined;
      throw error;
    });
    await initialized;

    // The registry file is authoritative. The unique transaction claim fences
    // concurrent gateways without leaving an index that can outlive that file.
    return withProjectLock(`folder-project:${key}`, () => db.transaction().execute(async tx => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(tx);
      await sql`INSERT INTO project_folder_claims (folder_key) VALUES (${key}) ON CONFLICT DO NOTHING`.execute(tx);
      const result = await operation();
      await sql`DELETE FROM project_folder_claims WHERE folder_key = ${key}`.execute(tx);
      return result;
    }));
  };
}
