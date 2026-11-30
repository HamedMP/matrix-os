/**
 * Hiring factory computers (spec 2730 D5): owners the software-factory flag allows only, never a
 * runtime token, the cap enforced inside the slot-insert transaction,
 * idempotent per client request, class `factory`, ≥ 16 GB, developer tools.
 */
import type { Context } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCustomerVpsConfig } from "../../../packages/platform/src/customer-vps-config.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { parsePlatformFactoryConfig, type FactoryProvisioningConfig } from "../../../packages/platform/src/factory/config.js";
import { countFactoryComputers, migratePlatformFactorySchema } from "../../../packages/platform/src/factory/database.js";
import {
  createFactoryMachineEnqueuer, createFactoryProvisioningRoutes, factoryRuntimeSlot,
} from "../../../packages/platform/src/factory/provisioning.js";
import { AccountDeletionRepository } from "../../../packages/platform/src/account-deletion/repository.js";
import { SUPPORT_PUBLIC_KEY_FIXTURE } from "../support-public-key-fixture.js";
import { createTestPlatformDb } from "../platform-db-test-helper.js";
import { createPreviewPairPostgresFixture } from "../preview-pair-postgres-support.js";
import { ADA, MAIN, SECRET, destroyTestPlatformDb, flagAccess, handleToken, insertMachine, runtimeHeaders, runtimeTokenFor } from "./fixtures.js";

const customerVps = loadCustomerVpsConfig({
  MATRIX_SUPPORT_SSH_PUBLIC_KEY: SUPPORT_PUBLIC_KEY_FIXTURE, PLATFORM_PORT: "9000", PLATFORM_SECRET: SECRET, HETZNER_API_TOKEN: "token",
  S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "b", S3_ENDPOINT: "https://r2.example", R2_BUCKET: "matrixos-sync",
});
const provisioning = (limit = "2") => parsePlatformFactoryConfig({
  PLATFORM_SECRET: SECRET, MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT: limit,
}).provisioning as FactoryProvisioningConfig;

let db: PlatformDB | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await destroyTestPlatformDb(db);
});

async function setup(options: { limit?: string; realPostgres?: boolean } = {}) {
  ({ db } = options.realPostgres ? await createPreviewPairPostgresFixture() : await createTestPlatformDb());
  await migratePlatformFactorySchema(db.kysely);
  await insertMachine(db, MAIN);
  const dispatch = vi.fn(async () => {});
  let n = 0;
  const app = createFactoryProvisioningRoutes({
    db, config: provisioning(options.limit), dispatch, access: flagAccess(["user_owner"]),
    authenticate: async (c: Context) => {
      const who = c.req.header("x-test-user");
      return who ? { clerkUserId: who } : null;
    },
    enqueue: createFactoryMachineEnqueuer({ config: customerVps }),
    machineIdFactory: () => `00000000-0000-4000-8000-00000000000${(n += 1)}`,
    slotSuffix: () => `a1b2c${n}`,
    log: () => {},
  });
  return { app, dispatch, db };
}

const hire = (app: Awaited<ReturnType<typeof setup>>["app"], body: unknown, headers: Record<string, string> = { "x-test-user": "user_owner" }) =>
  app.request("/api/auth/factory/computers", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("factory computer provisioning", () => {
  // Fault: a hire writes a customer-class machine, a small size, the wrong tools, or no provisioning job.
  it("creates a factory-class slot with its job, size class and developer tools", async () => {
    const { app, dispatch, db: database } = await setup();
    const response = await hire(app, { clientRequestId: "hire-ada-0001", employeeName: "Ada Lovelace" });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({ machineId: "00000000-0000-4000-8000-000000000001", runtimeSlot: "f-ada-lovelace-a1b2c1", status: "provisioning", duplicate: false });
    const row = await database.executor.selectFrom("user_machines").selectAll().where("machine_id", "=", body.machineId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ provisioning_class: "factory", handle: "alice", runtime_slot: "f-ada-lovelace-a1b2c1", server_type: "cpx42", status: "provisioning" });
    expect(JSON.parse(row.developer_tools)).toEqual(["codex", "claude-code"]);
    const job = await database.executor.selectFrom("provisioning_jobs").selectAll().where("machine_id", "=", body.machineId).executeTakeFirstOrThrow();
    expect(job.status).toBe("queued");
    expect(dispatch).toHaveBeenCalledWith(job.job_id);
  });

  // Fault: a retried hire creates a second computer.
  it("returns the same computer for a repeated client request id", async () => {
    const { app, db: database } = await setup();
    const first = await (await hire(app, { clientRequestId: "hire-ada-0001", employeeName: "Ada" })).json();
    const again = await hire(app, { clientRequestId: "hire-ada-0001", employeeName: "Ada" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ...first, duplicate: true });
    expect(await countFactoryComputers(database, "user_owner")).toBe(1);
  });

  // Fault: two hires on independent PostgreSQL connections both pass the cap check and exceed the limit.
  it.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)("enforces the cap across independent PostgreSQL connections", async () => {
    const { app, db: database } = await setup({ limit: "1", realPostgres: true });
    const results = await Promise.all([
      hire(app, { clientRequestId: "hire-race-0001", employeeName: "Ada" }),
      hire(app, { clientRequestId: "hire-race-0002", employeeName: "Lin" }),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    const refused = results.find((response) => response.status === 409)!;
    expect(await refused.json()).toEqual({ error: { code: "factory_computer_limit" } });
    expect(await countFactoryComputers(database, "user_owner")).toBe(1);
  });

  // Fault: a non-allowlisted owner, an anonymous caller, or a computer's runtime token can provision.
  it("refuses non-allowlisted owners, anonymous callers and runtime tokens", async () => {
    const { app, db: database, dispatch } = await setup();
    expect((await hire(app, { clientRequestId: "hire-bob-0001", employeeName: "Bob" }, { "x-test-user": "user_bob" })).status).toBe(403);
    expect((await hire(app, { clientRequestId: "hire-anon-001", employeeName: "Anon" }, {})).status).toBe(401);
    // Even when the session authenticator would accept the request, runtime credentials are refused first.
    for (const headers of [
      { ...runtimeHeaders(ADA, runtimeTokenFor(ADA)), "x-test-user": "user_owner" },
      { authorization: `Bearer ${handleToken()}`, "x-test-user": "user_owner" },
      { authorization: `Bearer ${runtimeTokenFor(MAIN)}`, "x-test-user": "user_owner" },
    ]) {
      expect((await hire(app, { clientRequestId: "hire-rt-00001", employeeName: "Rt" }, headers)).status).toBe(401);
    }
    expect((await hire(app, { clientRequestId: "short", employeeName: "Ada" })).status).toBe(400);
    expect(await countFactoryComputers(database, "user_owner")).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  // Fault: an owner without a main computer gets an orphan factory computer.
  it("refuses an allowlisted owner without a main computer", async () => {
    const { app, db: database } = await setup();
    await database.executor.updateTable("user_machines").set({ deleted_at: "2026-11-29T00:00:00Z" }).where("machine_id", "=", MAIN.machineId).execute();
    expect((await hire(app, { clientRequestId: "hire-ada-0001", employeeName: "Ada" })).status).toBe(409);
  });

  // Fault: an owner with account deletion scheduled is told a computer is provisioning that the dispatcher will refuse.
  it("refuses a hire while the owner's account deletion is pending", async () => {
    const deletionSecret = "factory-deletion-admission-secret-0001";
    vi.stubEnv("ACCOUNT_DELETION_SECRET", deletionSecret);
    const { app, db: database, dispatch } = await setup();
    await new AccountDeletionRepository(database.kysely, { secret: deletionSecret }).accept({ clerkUserId: "user_owner", appleTokens: [] }, false);
    const response = await hire(app, { clientRequestId: "hire-ada-0001", employeeName: "Ada" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: "provisioning_refused" } });
    expect(await countFactoryComputers(database, "user_owner")).toBe(0);
    expect(await database.executor.selectFrom("provisioning_jobs").selectAll().execute()).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  // Fault: hostile names produce an invalid or colliding slot.
  it("derives a valid runtime slot from any employee name", () => {
    expect(factoryRuntimeSlot("Ada Lovelace", "abc123")).toBe("f-ada-lovelace-abc123");
    expect(factoryRuntimeSlot("../../etc;rm", "abc123")).toBe("f-etc-rm-abc123");
    expect(factoryRuntimeSlot("💥", "abc123")).toBe("f-emp-abc123");
    expect(factoryRuntimeSlot("x".repeat(60), "abc123").length).toBeLessThanOrEqual(32);
  });
});
