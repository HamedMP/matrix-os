import { randomInt } from "node:crypto";
import { sql } from "kysely";
import { z } from "zod/v4";
import type { PlatformDB } from "../db.js";
import type { PlatformMigrationExecutor } from "../database/migration-types.js";

/**
 * "Add a computer" wizard codes (spec 2798 §3.3, §5.1, Figma 87.1). The owner's wizard registers a
 * unique, expiring code bound to the signed-in owner; a machine that runs the one-line command
 * presents only that code to `/api/compute-nodes/enroll/start`, which claims it once and opens an
 * enrollment bound to the same owner. Approval stays the one enrollment decision in
 * `compute_node_enrollments`; there is no second approval record.
 */
export const WIZARD_PAIR_CODE_TTL_MINUTES = 15;
/** A code younger than this is handed out again, so toggling wizard options does not mint new codes. */
export const WIZARD_PAIR_CODE_REUSE_MINUTES = 10;
/** Spec 2798 §7.1: at most 20 open codes per owner. */
export const WIZARD_PAIR_CODE_MAX_OPEN = 20;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** What the wizard asked for; the owner never comes from the body. */
export const WizardPairCodeRequestSchema = z.strictObject({
  os: z.enum(["linux", "macos", "windows_wsl", "raspberry_pi"]),
  footprint: z.enum(["lightweight", "full"]),
  transport: z.enum(["tailscale", "ssh"]),
  browserSidecar: z.boolean(),
  keepAwake: z.boolean(),
});
export type WizardPairCodeRequest = z.infer<typeof WizardPairCodeRequestSchema>;

export async function migrateWizardPairCodes(db: PlatformMigrationExecutor) {
  await sql`CREATE TABLE IF NOT EXISTS compute_node_pair_codes (
    user_code text PRIMARY KEY CHECK (user_code ~ '^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$'),
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
    options jsonb NOT NULL, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, claimed_at timestamptz
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS compute_node_pair_codes_owner ON compute_node_pair_codes (owner_id, created_at DESC)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS compute_node_pair_codes_expiry ON compute_node_pair_codes (expires_at)`.execute(db);
  // Set when a wizard code opened the enrollment: only that owner may read, approve or deny it,
  // and it keeps the transport and footprint the wizard issued.
  await sql`ALTER TABLE compute_node_enrollments ADD COLUMN IF NOT EXISTS bound_owner text`.execute(db);
  await sql`ALTER TABLE compute_node_enrollments ADD COLUMN IF NOT EXISTS wizard_options jsonb`.execute(db);
}

/** Its own migration scope and generation, applied after WS-15's `compute-node-network` scope. */
export const WIZARD_PAIR_CODES_MIGRATION = { scope: "compute-node-wizard", revision: { generation: 1, fingerprint: "compute-node-wizard-pair-codes-v1" } } as const;

export type IssueWizardPairCodeResult = { userCode: string; expiresAt: string } | "capacity";

function newCode(): string {
  const pick = () => ALPHABET[randomInt(ALPHABET.length)];
  return `${Array.from({ length: 4 }, pick).join("")}-${Array.from({ length: 4 }, pick).join("")}`;
}

/**
 * Re-issues a code with the wizard's current options. A node start may claim the code between the
 * reuse lookup and this statement (the claim does not take the owner's issuer lock), so the guard
 * lives in this UPDATE itself: a claimed or expired code is never handed out again.
 */
export async function refreshWizardPairCode(trx: PlatformDB, owner: string, userCode: string, options: WizardPairCodeRequest): Promise<{ userCode: string; expiresAt: string } | null> {
  const row = (await sql<{ user_code: string; expires_at: Date }>`
    UPDATE compute_node_pair_codes SET options = ${JSON.stringify(options)}::jsonb
    WHERE user_code = ${userCode} AND owner_id = ${owner} AND claimed_at IS NULL AND expires_at > clock_timestamp()
    RETURNING user_code, expires_at`.execute(trx.executor)).rows[0];
  return row ? { userCode: row.user_code, expiresAt: new Date(row.expires_at).toISOString() } : null;
}

/**
 * A live code for this owner: the newest unclaimed one under 10 minutes old, or a new one. Expired
 * codes of this owner are swept first. A new code never matches a live enrollment's code.
 */
export async function issueWizardPairCode(db: PlatformDB, owner: string, options: WizardPairCodeRequest): Promise<IssueWizardPairCodeResult> {
  return db.transaction(async (trx) => {
    // One issuer per owner at a time, so the reuse check and the cap cannot race.
    await sql`SELECT pg_advisory_xact_lock(279800010, hashtext(${owner}))`.execute(trx.executor);
    await sql`DELETE FROM compute_node_pair_codes WHERE owner_id = ${owner} AND expires_at <= clock_timestamp()`.execute(trx.executor);
    const candidate = (await sql<{ user_code: string }>`SELECT user_code FROM compute_node_pair_codes
      WHERE owner_id = ${owner} AND claimed_at IS NULL AND expires_at > clock_timestamp()
        AND created_at > clock_timestamp() - make_interval(mins => ${WIZARD_PAIR_CODE_REUSE_MINUTES})
      ORDER BY created_at DESC LIMIT 1`.execute(trx.executor)).rows[0];
    const reusable = candidate ? await refreshWizardPairCode(trx, owner, candidate.user_code, options) : null;
    if (reusable) return reusable;
    const open = (await sql<{ total: string }>`SELECT count(*) AS total FROM compute_node_pair_codes
      WHERE owner_id = ${owner} AND claimed_at IS NULL`.execute(trx.executor)).rows[0];
    if (Number(open?.total ?? 0) >= WIZARD_PAIR_CODE_MAX_OPEN) return "capacity" as const;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = newCode();
      const inserted = (await sql<{ expires_at: Date }>`
        INSERT INTO compute_node_pair_codes (user_code, owner_id, options, created_at, expires_at)
        SELECT ${code}, ${owner}, ${JSON.stringify(options)}::jsonb, clock_timestamp(), clock_timestamp() + make_interval(mins => ${WIZARD_PAIR_CODE_TTL_MINUTES})
        WHERE NOT EXISTS (SELECT 1 FROM compute_node_enrollments WHERE user_code = ${code.replace("-", "")})
        ON CONFLICT (user_code) DO NOTHING RETURNING expires_at`.execute(trx.executor)).rows[0];
      if (inserted) return { userCode: code, expiresAt: new Date(inserted.expires_at).toISOString() };
    }
    throw new Error("Wizard pair code unavailable");
  });
}

/**
 * Claims an unexpired, unclaimed wizard code once, inside the start transaction, and returns its
 * owner. An unknown, expired or already claimed code returns null: the start must then refuse,
 * never fall back to an unbound enrollment.
 */
export async function claimWizardPairCode(trx: PlatformDB, userCode: string, node: { transport: "ssh" | "tailscale"; footprint: "lightweight" }): Promise<{ owner: string; options: WizardPairCodeRequest; expiresAt: Date } | null> {
  // The node must run what the wizard issued; a mismatch leaves the code unclaimed.
  const row = (await sql<{ owner_id: string; options: unknown; expires_at: Date }>`UPDATE compute_node_pair_codes SET claimed_at = clock_timestamp()
    WHERE user_code = ${userCode} AND claimed_at IS NULL AND expires_at > clock_timestamp()
      AND options->>'transport' = ${node.transport} AND options->>'footprint' = ${node.footprint}
    RETURNING owner_id, options, expires_at`.execute(trx.executor)).rows[0];
  if (!row) return null;
  const options = WizardPairCodeRequestSchema.safeParse(row.options);
  return options.success ? { owner: row.owner_id, options: options.data, expiresAt: new Date(row.expires_at) } : null;
}
