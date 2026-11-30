/**
 * Funded-AI runtime token on factory computers (spec 2730 "Inference": the
 * owner picks the access source at hire). A factory computer gets the
 * funded-AI runtime token only when its employee was hired on Matrix AI; an
 * own-login hire never holds a credential that can spend Matrix credits.
 */
import type { Context } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderCloudInitTemplate } from "../../../packages/platform/src/customer-vps-cloud-init.js";
import { loadCustomerVpsConfig } from "../../../packages/platform/src/customer-vps-config.js";
import { DEFAULT_CLOUD_INIT_TEMPLATE, buildHostConfig } from "../../../packages/platform/src/customer-vps-host-config.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { parsePlatformFactoryConfig, type FactoryProvisioningConfig } from "../../../packages/platform/src/factory/config.js";
import { factoryHostConfigInput, migratePlatformFactorySchema } from "../../../packages/platform/src/factory/database.js";
import { createFactoryMachineEnqueuer, createFactoryProvisioningRoutes } from "../../../packages/platform/src/factory/provisioning.js";
import { buildPlatformRuntimeVerificationToken } from "../../../packages/platform/src/platform-token.js";
import { SUPPORT_PUBLIC_KEY_FIXTURE } from "../support-public-key-fixture.js";
import { createTestPlatformDb } from "../platform-db-test-helper.js";
import { MAIN, SECRET, destroyTestPlatformDb, flagAccess, insertMachine } from "./fixtures.js";

const baseEnv = {
  MATRIX_SUPPORT_SSH_PUBLIC_KEY: SUPPORT_PUBLIC_KEY_FIXTURE, PLATFORM_PORT: "9000", PLATFORM_SECRET: SECRET, HETZNER_API_TOKEN: "token",
  S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "b", S3_ENDPOINT: "https://r2.example", R2_BUCKET: "matrixos-sync",
};
const customerVps = loadCustomerVpsConfig(baseEnv);
const identity = { handle: "alice", machineId: "00000000-0000-4000-8000-000000002730", runtimeSlot: "f-ada" };
const fundedToken = (runtimeSlot = identity.runtimeSlot) => buildPlatformRuntimeVerificationToken({ ...identity, runtimeSlot }, SECRET, 1);

function lines(input: { runtimeSlot: string; provisioningClass?: "customer" | "factory"; factoryAccessSource?: "matrix_ai" | "own_login" }) {
  const host = buildHostConfig(
    customerVps,
    { clerkUserId: "user_owner", handle: "alice", developerTools: [], ...input },
    identity.machineId, "r".repeat(64), "2026-11-01T01:00:00.000Z", "p".repeat(48),
    { imageVersion: "v1", hostBundleUrl: "https://bundles.example/v1.tar.gz" } as never, 1,
  );
  return renderCloudInitTemplate(DEFAULT_CLOUD_INIT_TEMPLATE, host).split("\n").map((line) => line.trim()).filter(Boolean);
}

describe("funded-AI runtime token on factory computers", () => {
  // Fault: an own-login employee computer holds a credential that can draw on the owner's Matrix AI credits.
  it.each([undefined, "own_login"] as const)("is not written for a factory computer hired with %s", (factoryAccessSource) => {
    const env = lines({ runtimeSlot: identity.runtimeSlot, provisioningClass: "factory", ...(factoryAccessSource ? { factoryAccessSource } : {}) });
    expect(env).toContain("MATRIX_FUNDED_AI_RUNTIME_TOKEN=withheld");
    expect(env).toContain("MATRIX_FUNDED_AI_ENABLED=false");
    expect(env.join("\n")).not.toContain(fundedToken());
  });

  // Fault: a Matrix AI hire cannot run its harness, or receives a token for another machine.
  it("is written, for that machine only, when the employee was hired on Matrix AI", () => {
    const env = lines({ runtimeSlot: identity.runtimeSlot, provisioningClass: "factory", factoryAccessSource: "matrix_ai" });
    expect(env).toContain(`MATRIX_FUNDED_AI_RUNTIME_TOKEN=${fundedToken()}`);
    expect(env).not.toContain(`MATRIX_FUNDED_AI_RUNTIME_TOKEN=${fundedToken("primary")}`);
  });

  // Fault: the factory rule strips the token from ordinary computers.
  it("keeps the token on customer computers", () => {
    expect(lines({ runtimeSlot: "primary", provisioningClass: "customer" })).toContain(`MATRIX_FUNDED_AI_RUNTIME_TOKEN=${fundedToken("primary")}`);
    expect(lines({ runtimeSlot: "primary" })).toContain(`MATRIX_FUNDED_AI_RUNTIME_TOKEN=${fundedToken("primary")}`);
  });
});

describe("access source recorded at hire", () => {
  let db: PlatformDB | undefined;
  afterEach(async () => destroyTestPlatformDb(db));

  async function setup() {
    ({ db } = await createTestPlatformDb());
    await migratePlatformFactorySchema(db.kysely);
    await insertMachine(db, MAIN);
    let n = 0;
    const app = createFactoryProvisioningRoutes({
      db,
      config: parsePlatformFactoryConfig({ PLATFORM_SECRET: SECRET }).provisioning as FactoryProvisioningConfig,
      access: flagAccess(["user_owner"]),
      dispatch: vi.fn(async () => {}),
      authenticate: async (_c: Context) => ({ clerkUserId: "user_owner" }),
      enqueue: createFactoryMachineEnqueuer({ config: customerVps }),
      machineIdFactory: () => `00000000-0000-4000-8000-00000000010${(n += 1)}`,
      log: () => {},
    });
    const hire = async (body: unknown) => (await app.request("/api/auth/factory/computers", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<{ machineId: string }>;
    return { db, hire };
  }

  // Fault: provisioning or recovery cannot tell a Matrix AI hire from an own-login hire, or a stray value is accepted.
  it("stores the hire's access source for the host config, defaulting to own login", async () => {
    const { db: database, hire } = await setup();
    const funded = await hire({ clientRequestId: "hire-ada-0001", employeeName: "Ada", accessSource: "matrix_ai" });
    const own = await hire({ clientRequestId: "hire-lin-0001", employeeName: "Lin" });
    const machine = (machineId: string) => ({ machineId, provisioningClass: "factory" });
    expect(await factoryHostConfigInput(database, machine(funded.machineId))).toEqual({ factoryAccessSource: "matrix_ai" });
    expect(await factoryHostConfigInput(database, machine(own.machineId))).toEqual({ factoryAccessSource: "own_login" });
    // Unknown factory machines fall back to no funded token; other classes need no lookup.
    expect(await factoryHostConfigInput(database, machine("00000000-0000-4000-8000-000000009999"))).toEqual({ factoryAccessSource: "own_login" });
    expect(await factoryHostConfigInput(database, { machineId: "m-main", provisioningClass: "customer" })).toEqual({});
  });

  // Fault: an invalid access source silently provisions a computer.
  it("refuses an unknown access source", async () => {
    const { hire } = await setup();
    expect(await hire({ clientRequestId: "hire-bad-0001", employeeName: "Bad", accessSource: "owner_card" })).toEqual({ error: { code: "invalid_request" } });
  });
});
