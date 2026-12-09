import { sql } from "kysely";
import type { PlatformDB } from "../db.js";
import type { HeadscaleController } from "./headscale-controller.js";
import { nextNetworkCleanup } from "./network-grants.js";

/** Repeated after the last possible enrollment finishes, including across worker restarts. */
export async function cleanNetworkGrant(db: PlatformDB, controller: HeadscaleController, at = new Date()) {
  const grant = await nextNetworkCleanup(db, at);
  if (!grant) return false;
  await controller.revoke({ id: grant.userId, name: grant.name }, grant.keyId);
  if (at.getTime() >= grant.expiresAt.getTime() + 30_000) {
    await sql`UPDATE compute_network_grants SET cleaned_at = ${at}, cleanup_after = NULL
      WHERE attempt_id = ${grant.attemptId} AND cleaned_at IS NULL`.execute(db.executor);
  }
  return true;
}
