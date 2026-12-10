import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { migrateLegacySetupImport } from "../packages/gateway/src/setup-import/history-migration.js";
import type { SetupImportDatabase } from "../packages/gateway/src/setup-import/store.js";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    "matrix-home": { type: "string" }, "owner-id": { type: "string" },
    "dry-run": { type: "boolean" }, apply: { type: "boolean" },
  } });
  const matrixHome = values["matrix-home"];
  const ownerId = values["owner-id"];
  const connectionString = process.env.GATEWAY_DATABASE_URL;
  if (!matrixHome || !isAbsolute(matrixHome) || !ownerId || ownerId.length > 256 || !connectionString || (values.apply && values["dry-run"])) {
    console.error("Set GATEWAY_DATABASE_URL and pass --matrix-home <absolute path> --owner-id <id> [--dry-run | --apply]");
    process.exitCode = 2;
    return;
  }
  const pool = new Pool({
    connectionString, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 30_000,
    options: "-c default_transaction_read_only=on",
  });
  const db = new Kysely<SetupImportDatabase>({ dialect: new PostgresDialect({ pool }) });
  try {
    const report = await migrateLegacySetupImport(db, { ownerId, matrixHome, mode: values.apply ? "apply" : "dry-run" });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await db.destroy();
  }
}

try {
  await main();
} catch (error: unknown) {
  console.error("Setup Import history migration failed", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
}
