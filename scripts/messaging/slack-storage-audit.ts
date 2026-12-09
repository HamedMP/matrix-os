/**
 * Spec 2795 A2: count owner rows that hold fetched Slack thread context or unresolved legacy evidence.
 * Read-only (the session is opened with default_transaction_read_only). Prints counts only, never row content.
 *
 * Usage (on a test VPS):
 *   GATEWAY_DATABASE_URL=postgres://... bun run scripts/messaging/slack-storage-audit.ts
 * Exit code 0 when the total is 0, 1 when confirmed or unverified rows remain, 2 on misuse.
 */
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { auditSlackStoredContext } from "../../packages/gateway/src/slack/storage-scrub.js";

const url = process.env.GATEWAY_DATABASE_URL;
if (!url) {
  console.error("Set GATEWAY_DATABASE_URL");
  process.exit(2);
}
const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 60_000,
  options: "-c default_transaction_read_only=on" });
const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
try {
  const result = await auditSlackStoredContext(db);
  console.log(JSON.stringify({ recordedAt: new Date().toISOString(), ...result }));
  process.exitCode = result.total === 0 ? 0 : 1;
} finally {
  await db.destroy();
}
