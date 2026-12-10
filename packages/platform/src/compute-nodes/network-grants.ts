import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { PlatformDB } from "../db.js";

export interface ApprovedNetworkBinding {
  enrollmentId: string;
  nodeId: string;
  owner: string;
  revision: number;
}

/** Invoked inside the human approval transaction only for explicit managed-network consent. */
export async function bindApprovedNetwork(trx: PlatformDB, binding: ApprovedNetworkBinding) {
  if (!trx.executor.isTransaction) throw new Error("Approval transaction required");
  await sql`INSERT INTO compute_network_owners(owner_id, namespace_name)
    VALUES (${binding.owner}, ${"matrix-" + randomUUID()}) ON CONFLICT (owner_id) DO NOTHING`.execute(trx.executor);
  // A repeated approval may confirm only the exact existing, active binding.
  const result = await sql`INSERT INTO compute_network_approvals AS a(enrollment_id, node_id, owner_id, revision)
    VALUES (${binding.enrollmentId}, ${binding.nodeId}, ${binding.owner}, ${binding.revision})
    ON CONFLICT (enrollment_id) DO UPDATE SET revision = a.revision
    WHERE a.owner_id = excluded.owner_id AND a.node_id = excluded.node_id
      AND a.revision = excluded.revision AND NOT a.retired RETURNING enrollment_id`.execute(trx.executor);
  if (!result.rows.length) throw new Error("Network approval conflict");
}

export async function claimNetworkKey(db: PlatformDB, binding: ApprovedNetworkBinding, at: Date, verifiedUnusedAttempt?: string) {
  return db.transaction(async trx => {
    const owner = (await sql<{ namespace_name: string; provider_user_id: string | null }>`
      SELECT namespace_name, provider_user_id FROM compute_network_owners
      WHERE owner_id = ${binding.owner} FOR UPDATE`.execute(trx.executor)).rows[0];
    if (!owner) return { status: "denied" } as const;
    const approved = await sql`SELECT 1 FROM compute_network_approvals
      WHERE enrollment_id = ${binding.enrollmentId} AND owner_id = ${binding.owner} AND node_id = ${binding.nodeId}
        AND revision = ${binding.revision} AND NOT retired FOR UPDATE`.execute(trx.executor);
    if (!approved.rows.length) return { status: "denied" } as const;
    const recent = new Date(at.getTime() - 600_000);
    const limited = await sql`SELECT 1 FROM compute_network_grants g JOIN compute_network_approvals a USING (enrollment_id)
      WHERE a.owner_id = ${binding.owner} AND g.created_at > ${recent} OFFSET 4 LIMIT 1`.execute(trx.executor);
    if (limited.rows.length) return { status: "limited" } as const;
    const outstanding = (await sql<{ attempt: string; userId: string | null; keyId: string | null; expires: Date }>`
      SELECT attempt_id AS attempt, provider_user_id AS "userId", provider_key_id AS "keyId", expires_at AS expires
      FROM compute_network_grants WHERE enrollment_id = ${binding.enrollmentId}
        AND cleaned_at IS NULL AND superseded_at IS NULL AND (expires_at > ${at} OR provider_key_id IS NOT NULL)
      ORDER BY created_at DESC LIMIT 1 FOR UPDATE`.execute(trx.executor)).rows[0];
    if (outstanding) {
      if (!outstanding.userId || !outstanding.keyId || outstanding.expires.getTime() + 30_000 > at.getTime()) {
        return { status: "limited" } as const;
      }
      if (verifiedUnusedAttempt !== outstanding.attempt) {
        return { status: "verify", attempt: outstanding.attempt, userId: outstanding.userId, keyId: outstanding.keyId } as const;
      }
      // Preserve the key ID for eventual node removal even after a replacement.
      await sql`UPDATE compute_network_grants SET superseded_at = ${at}
        WHERE attempt_id = ${outstanding.attempt}`.execute(trx.executor);
    }
    const attemptId = randomUUID();
    const expiresAt = new Date(at.getTime() + 120_000);
    await sql`INSERT INTO compute_network_grants(attempt_id, enrollment_id, created_at, expires_at)
      VALUES (${attemptId}, ${binding.enrollmentId}, ${at}, ${expiresAt})`.execute(trx.executor);
    return { status: "claimed", attemptId, expiresAt, namespaceName: owner.namespace_name, userId: owner.provider_user_id } as const;
  });
}

/** Lock the approval before the grant, the same order used by removal. */
export async function finishNetworkKey(db: PlatformDB, attemptId: string, userId: string, keyId: string, at: Date) {
  return db.transaction(async trx => {
    const approval = (await sql<{ owner_id: string; retired: boolean }>`SELECT a.owner_id, a.retired
      FROM compute_network_grants g JOIN compute_network_approvals a USING (enrollment_id)
      WHERE g.attempt_id = ${attemptId} FOR UPDATE OF a`.execute(trx.executor)).rows[0];
    if (!approval) throw new Error("Unknown network grant");
    const recorded = await sql`UPDATE compute_network_grants SET provider_user_id = ${userId}, provider_key_id = ${keyId},
      cleanup_after = CASE WHEN ${approval.retired} OR expires_at <= GREATEST(CAST(${at} AS timestamptz), clock_timestamp()) THEN CAST(${at} AS timestamptz) ELSE NULL END
      WHERE attempt_id = ${attemptId} AND provider_key_id IS NULL
        AND EXISTS (SELECT 1 FROM compute_network_owners
          WHERE owner_id = ${approval.owner_id} AND provider_user_id = ${userId})
      RETURNING cleanup_after`.execute(trx.executor);
    if (!recorded.rows.length) return false;
    return (recorded.rows[0] as { cleanup_after: Date | null }).cleanup_after === null;
  });
}

/** Called before minting. Concurrent nodes of an owner must resolve one controller namespace. */
export async function bindProviderUser(db: PlatformDB, owner: string, userId: string) {
  const result = await sql`UPDATE compute_network_owners SET provider_user_id = ${userId}
    WHERE owner_id = ${owner} AND (provider_user_id IS NULL OR provider_user_id = ${userId})
    RETURNING owner_id`.execute(db.executor);
  if (!result.rows.length) throw new Error("Managed network unavailable");
}

export async function retireNetworkBinding(trx: PlatformDB, binding: ApprovedNetworkBinding) {
  if (!trx.executor.isTransaction) throw new Error("Removal transaction required");
  const retired = await sql`UPDATE compute_network_approvals SET retired = true WHERE enrollment_id = ${binding.enrollmentId}
    AND node_id = ${binding.nodeId} AND owner_id = ${binding.owner} AND revision = ${binding.revision}
    RETURNING enrollment_id`.execute(trx.executor);
  if (!retired.rows.length) return;
  await sql`UPDATE compute_network_grants SET cleanup_after = CURRENT_TIMESTAMP
    WHERE enrollment_id = ${binding.enrollmentId} AND provider_key_id IS NOT NULL AND cleaned_at IS NULL`.execute(trx.executor);
}

export async function nextNetworkCleanup(db: PlatformDB, at: Date) {
  return (await sql<{ attemptId: string; userId: string; keyId: string; name: string; expiresAt: Date }>`
    WITH next AS (SELECT g.attempt_id FROM compute_network_grants g WHERE g.cleaned_at IS NULL AND g.cleanup_after <= ${at}
      ORDER BY g.cleanup_after, g.attempt_id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE compute_network_grants g SET cleanup_after = CAST(${at} AS timestamptz) + INTERVAL '30 seconds'
    FROM next, compute_network_approvals a, compute_network_owners o
    WHERE g.attempt_id = next.attempt_id AND a.enrollment_id = g.enrollment_id AND o.owner_id = a.owner_id
    RETURNING g.attempt_id AS "attemptId", g.provider_user_id AS "userId", g.provider_key_id AS "keyId",
      o.namespace_name AS name, g.expires_at AS "expiresAt"`.execute(db.executor)).rows[0];
}
