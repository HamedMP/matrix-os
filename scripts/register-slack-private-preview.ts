// Operator-only import into the isolated Slack callback database. No provisioning, OAuth or host writes.
import { pathToFileURL } from "node:url";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { z } from "zod/v4";
import type { PlatformDatabase } from "../packages/platform/src/db.js";
import { loadSharedSlackPreview, matchesSharedSlackHome, selectSharedSlackMachines, SharedSlackMachineSchema } from "../packages/platform/src/slack/shared-preview.js";
import { SlackAppIdSchema } from "../packages/platform/src/slack/types.js";
import { loadSlackPreviewHandle } from "../packages/platform/src/slack/home-resolver.js";

const Inventory = z.strictObject({
  checkedAt: z.iso.datetime(), installationGeneration: z.number().int().positive(), machines: z.array(SharedSlackMachineSchema).min(1).max(2),
});
function reject(): never { throw new Error("Private Slack Preview registration refused"); }

export async function registerSlackPrivatePreviews(db: Kysely<PlatformDatabase>, env: NodeJS.ProcessEnv, input: unknown, apply = false) {
  const roster = loadSharedSlackPreview(env, loadSlackPreviewHandle(env));
  const appId = SlackAppIdSchema.parse(env.SLACK_APP_ID);
  const { checkedAt, installationGeneration, machines } = Inventory.parse(input);
  const age = Date.now() - Date.parse(checkedAt);
  if (!roster || age < 0 || age > 300_000 || new Set(machines.map(m => m.machineId)).size !== machines.length) reject();
  await db.transaction().execute(async trx => {
    // Serialize discovery and insert across operators. Never rewrite or resurrect an occupied slot.
    await sql`SELECT pg_advisory_xact_lock(hashtext('slack-private-preview-registration'))`.execute(trx);
    const installations = await sql<{ app_id: string; team_id: string; organization_id: string; installed_by: string; generation: number }>`
      SELECT app_id,team_id,organization_id,installed_by,generation FROM slack_installations
      WHERE state='active' LIMIT 2 FOR SHARE`.execute(trx);
    const [installed] = installations.rows;
    if (installations.rows.length !== 1 || installed.app_id !== appId || installed.team_id !== roster.teamId
      || installed.installed_by !== roster.ownerId || installed.organization_id !== roster.organizationId
      || installed.generation !== installationGeneration) reject();
    if (await trx.selectFrom("user_machines").select("machine_id")
      .where("provisioning_class", "not in", ["private-preview", "preview"]).executeTakeFirst()) reject();

    for (const machine of machines) {
      const member = roster.members.find(m => m.machineId === machine.machineId);
      if (!member?.home || !matchesSharedSlackHome(machine, member)
        || Date.parse(machine.provisionedAt) > Date.parse(checkedAt)) reject();
      const link = await sql`SELECT 1 FROM slack_employee_links WHERE app_id=${appId} AND team_id=${roster.teamId}
        AND organization_id=${roster.organizationId} AND actor_id=${member.actorId} AND slack_user_id=${member.slackUserId}
        FOR SHARE`.execute(trx);
      if (link.rows.length !== 1) reject();
      if (apply) {
        await sql`INSERT INTO user_machines
          (machine_id, clerk_user_id, handle, runtime_slot, provisioning_class, access_clerk_user_ids, status,
           activation_state, public_ipv4, source_pr, confirmed_bundle_version, provisioned_at, tls_spki_sha256)
          VALUES (${machine.machineId},${member.actorId},${member.handle},${member.handle},'private-preview','{}','running',
            'authorized',${machine.publicIPv4},${machine.sourcePr},${machine.confirmedBundleVersion},${machine.provisionedAt},${machine.tlsSpkiSha256})
          ON CONFLICT DO NOTHING`.execute(trx);
      }
      const rows = await selectSharedSlackMachines(trx)
        .where(eb => eb.or([eb("machine_id", "=", machine.machineId), eb("handle", "=", member.handle),
          eb.and([eb("deleted_at", "is", null), eb.or([eb("public_ipv4", "=", machine.publicIPv4),
            eb("tls_spki_sha256", "=", machine.tlsSpkiSha256),
            eb.and([eb("clerk_user_id", "=", member.actorId), eb("source_pr", "=", machine.sourcePr)])])])]))
        .limit(2).forShare().execute();
      if (!rows.length && !apply) continue;
      if (rows.length !== 1 || !matchesSharedSlackHome(rows[0], member)) reject();
    }
  });
}

async function main() {
  const { SLACK_PREVIEW_DATABASE_URL: connectionString, ...env } = process.env;
  const command = process.argv[2] ?? "check";
  if (!connectionString || env.PLATFORM_DATABASE_URL || env.DATABASE_URL || !["check", "register"].includes(command)
    || process.argv.length > 3 || !loadSharedSlackPreview(env, loadSlackPreviewHandle(env))) reject();
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || url.pathname.length < 2) reject();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8192) reject();
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 10_000 });
  const db = new Kysely<PlatformDatabase>({ dialect: new PostgresDialect({ pool }) });
  try {
    await registerSlackPrivatePreviews(db, env, input, command === "register");
    console.log(command === "register" ? "Private Preview registration verified" : "Private Preview checks passed (no writes)");
  } finally { await db.destroy(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("Private Slack Preview registration failed", error instanceof Error ? error.name : "UnknownError");
    process.exitCode = 1;
  });
}
