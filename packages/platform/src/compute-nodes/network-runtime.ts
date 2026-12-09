import { sql } from "kysely";
import type { ClerkAuth } from "../clerk-auth.js";
import { appOrigin } from "../origins.js";
import type { PlatformDB } from "../db.js";
import { runPlatformMigration } from "../migration-runner.js";
import { computeEnrollmentOwner } from "./owner-session.js";
import { createManagedEnrollmentApp } from "./managed-enrollment-app.js";
import { HeadscaleController } from "./headscale-controller.js";
import { cleanNetworkGrant } from "./network-cleanup.js";
import { migrateHostGrants, HOST_GRANTS_MIGRATION } from "./host-grants.js";
import { createTransportVerifier } from "./transport-readiness.js";
import { migrateComputeEnrollment } from "./enrollment-migration.js";
import { migrateComputeNetwork } from "./network-migration.js";
import { migrateWizardPairCodes, WIZARD_PAIR_CODES_MIGRATION } from "./wizard-pair-codes.js";

/** Installed capability is a dedicated control plane, configured only by its operator. */
export async function createComputeNetworkRuntime(deps: {
  db: PlatformDB; env: NodeJS.ProcessEnv; clerkAuth?: ClerkAuth;
  canIssue(): Promise<boolean>; backgroundWorkersEnabled: boolean;
}) {
  const { MATRIX_HEADSCALE_ADMIN_ORIGIN: admin, MATRIX_HEADSCALE_ADMIN_TOKEN: token,
    MATRIX_HEADSCALE_LOGIN_ORIGIN: login, MATRIX_COMPUTE_ENROLLMENT_ORIGIN: origin } = deps.env;
  if (![admin, token, login, origin].some(Boolean)) return null;
  if (!origin || ([admin, token, login].some(Boolean) && !(admin && token && login))) {
    throw new Error("Incomplete compute network configuration");
  }
  const managed = admin && token && login ? { controller: new HeadscaleController(admin, token), loginServer: login } : undefined;
  // Check again on each issue so corrected policy can recover without a restart.
  try {
    await managed?.controller.checkPolicy();
  } catch (error) {
    console.warn("[compute-network] controller policy unavailable", error instanceof Error ? "error" : "failure");
  }
  const routes = createManagedEnrollmentApp({
    verifyTransport: createTransportVerifier(deps.env.MATRIX_COMPUTE_READINESS_TARGETS),
    db: deps.db, managed, publicOrigin: origin, canIssue: deps.canIssue,
    publishableKey: deps.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    allowHttpLoopback: deps.env.NODE_ENV !== "production",
    edgeSecret: deps.env.EDGE_ROUTER_SECRET, installerSha256: deps.env.MATRIX_NODE_INSTALLER_SHA256,
    humanOwner: computeEnrollmentOwner({ db: deps.db, clerkAuth: deps.clerkAuth,
      platformJwtSecret: deps.env.PLATFORM_JWT_SECRET ?? "", publicOrigin: appOrigin(deps.env) }),
  });
  await deps.db.ready;
  await runPlatformMigration(deps.db.kysely, async trx => {
    await migrateComputeEnrollment(trx);
    await migrateComputeNetwork(trx);
  }, { scope: "compute-node-network", revision: { generation: 3, fingerprint: "compute-node-network-engine-v3" }, deadlockAttempts: 12 });
  await runPlatformMigration(deps.db.kysely, migrateHostGrants, { ...HOST_GRANTS_MIGRATION, deadlockAttempts: 12 });
  // Section 87 wizard codes: a separate scope, after the enrollment tables exist.
  await runPlatformMigration(deps.db.kysely, migrateWizardPairCodes, { ...WIZARD_PAIR_CODES_MIGRATION, deadlockAttempts: 12 });

  let inFlight: Promise<void> | undefined;
  async function maintain() {
    await deps.db.transaction(async trx => {
      await sql`DELETE FROM compute_node_nonces WHERE (node_id, nonce) IN
        (SELECT node_id, nonce FROM compute_node_nonces WHERE valid_until < now() ORDER BY valid_until LIMIT 500)`.execute(trx.executor);
      await sql`DELETE FROM compute_node_pair_codes WHERE user_code IN (SELECT user_code FROM compute_node_pair_codes
        WHERE expires_at < now() ORDER BY expires_at LIMIT 500)`.execute(trx.executor);
      await sql`DELETE FROM compute_node_enrollments WHERE id IN (SELECT id FROM compute_node_enrollments
        WHERE status IN ('pending','denied') AND expires_at < now() ORDER BY expires_at LIMIT 500)`.execute(trx.executor);
      await sql`DELETE FROM compute_network_grants WHERE attempt_id IN (SELECT attempt_id FROM compute_network_grants
        WHERE provider_key_id IS NULL AND expires_at < now() - INTERVAL '1 day' ORDER BY expires_at LIMIT 500)`.execute(trx.executor);
    });
    for (let count = 0; managed && count < 10; count++) {
      if (!(await cleanNetworkGrant(deps.db,managed.controller))) break;
    }
  }
  function tick() {
    if (inFlight) return;
    inFlight = maintain().catch((error: unknown) => {
      console.warn("[compute-network] maintenance deferred", error instanceof Error ? "error" : "failure");
    }).finally(() => { inFlight = undefined; });
  }
  const timer = deps.backgroundWorkersEnabled ? setInterval(tick, 15_000) : undefined;
  timer?.unref();
  return { routes, async shutdown() { clearInterval(timer); await inFlight; } };
}
