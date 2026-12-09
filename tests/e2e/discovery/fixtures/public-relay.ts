import { randomBytes } from "node:crypto";
import type { Hono } from "hono";
import { insertUserMachine } from "../../../../packages/platform/src/db.js";
import { migrateDiscoveryPublic } from "../../../../packages/platform/src/discovery/migration.js";
import { DiscoveryPublicStore } from "../../../../packages/platform/src/discovery/store.js";
import { registerDiscoveryPlatformRoutes } from "../../../../packages/platform/src/discovery/wiring.js";
import { buildPlatformSyncVerificationToken } from "../../../../packages/platform/src/platform-token.js";
import { createSubstrateRegistry } from "../../../../packages/platform/src/substrates/registry.js";
import { createTestPlatformDb } from "../../../platform/platform-db-test-helper.js";

const machine = { machineId: "discover-e2e-machine", handle: "discover-e2e", runtimeSlot: "owned-0a1b2c3d" };
const platformSecret = randomBytes(32).toString("hex");
export const respondentRelaySecret = buildPlatformSyncVerificationToken(machine, platformSecret);

/** Mount the platform's real public routes; the fixture provides a loopback host and code delivery. */
export async function mountPublicRelay(app: Hono, programmeId: string, interviewId: string, gatewayOrigin: () => string) {
  const { db } = await createTestPlatformDb({ freshSchema: true });
  let stop: (() => void) | undefined;
  try {
    await migrateDiscoveryPublic(db.executor);
    await insertUserMachine(db, {
      ...machine, clerkUserId: "owner_1", provisioningClass: "owned", substrate: "owned",
      status: "running", provisionedAt: new Date().toISOString(),
    });
    const store = new DiscoveryPublicStore(db, platformSecret);
    const { slug } = await store.createLink({ ...machine, programmeId, interviewId, expiresInDays: 14 }, new Date());
    let code = "";
    stop = registerDiscoveryPlatformRoutes(app, {
      db, platformSecret, env: { MATRIX_FLAGS: "all", NODE_ENV: "test" },
      mailer: { sendCode: async (message) => { code = message.code; } },
      substrates: createSubstrateRegistry([{
        kind: "owned", startsOnDemand: false,
        resolveUpstream: (_machine, { path }) => {
          const url = new URL(path, gatewayOrigin());
          return { url: url.href, hostHeader: url.host };
        },
        ensureRunning: async () => ({ state: "running" }),
      }]),
    });
    return {
      slug,
      get code() { return code; },
      async close() {
        stop?.();
        await db.destroy();
      },
    };
  } catch (error: unknown) {
    stop?.();
    await db.destroy();
    throw error;
  }
}
