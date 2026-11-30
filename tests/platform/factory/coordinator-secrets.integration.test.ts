/**
 * Rollout path for existing main computers (spec 2730 "Employee computer
 * isolation"): a customer main computer whose host env predates the factory
 * fetches its per-machine factory secrets with the handle token it already
 * holds. Primary slot only, never a factory computer, rate-limited.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryCoordinatorSecretsResponseSchema } from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createFactoryCoordinatorSecretsRoutes } from "../../../packages/platform/src/factory/coordinator-secrets.js";
import { createFactoryRateLimiter } from "../../../packages/platform/src/factory/relay-routes.js";
import {
  ADA, EXTRA, MAIN, SECRET, createFactoryPlatformDb, destroyTestPlatformDb, handleToken, insertMachine, relaySecretFor,
  runtimeHeaders, runtimeTokenFor, type MachineSpec,
} from "./fixtures.js";

const PATH = "/internal/factory/coordinator-secrets";
let db: PlatformDB;
beforeEach(async () => {
  db = await createFactoryPlatformDb();
  for (const machine of [MAIN, ADA]) await insertMachine(db, machine);
});
afterEach(async () => destroyTestPlatformDb(db));

function fetchSecrets(app: ReturnType<typeof createFactoryCoordinatorSecretsRoutes>["app"], from: MachineSpec, token: string) {
  return app.request(PATH, { method: "POST", headers: runtimeHeaders(from, token), body: "{}" });
}

describe("coordinator secrets route", () => {
  // Fault: a main computer installed before the factory can never verify its employees' envelopes until a re-render.
  it("gives the customer main computer its own per-machine secrets for its handle token", async () => {
    const { app } = createFactoryCoordinatorSecretsRoutes({ db, platformSecret: SECRET });
    const response = await fetchSecrets(app, MAIN, handleToken());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = FactoryCoordinatorSecretsResponseSchema.parse(await response.json());
    expect(body).toEqual({ runtimeToken: runtimeTokenFor(MAIN), relaySecret: relaySecretFor(MAIN), runtimeTokenEpoch: 1 });
  });

  // Fault: an employee computer learns the main computer's secrets (or its own relay key) and can forge deliveries.
  it("refuses factory computers, whatever token they present", async () => {
    const { app } = createFactoryCoordinatorSecretsRoutes({ db, platformSecret: SECRET });
    expect((await fetchSecrets(app, ADA, runtimeTokenFor(ADA))).status).toBe(403);
    expect((await fetchSecrets(app, ADA, handleToken())).status).toBe(401);
    // Claiming the main computer's identity with an employee's token fails too.
    expect((await fetchSecrets(app, MAIN, runtimeTokenFor(ADA))).status).toBe(401);
  });

  // Fault: an additional computer, which holds the same handle token, impersonates the main computer.
  it("refuses non-primary computers and a handle token shared with another computer", async () => {
    await insertMachine(db, EXTRA);
    const { app } = createFactoryCoordinatorSecretsRoutes({ db, platformSecret: SECRET });
    expect((await fetchSecrets(app, EXTRA, handleToken())).status).toBe(401);
    expect((await fetchSecrets(app, MAIN, handleToken())).status).toBe(401);
    // A main computer that already holds its per-machine token may refetch.
    expect((await fetchSecrets(app, MAIN, runtimeTokenFor(MAIN))).status).toBe(200);
  });

  // Fault: a missing or malformed identity reaches the secret derivation.
  it("validates the runtime headers and the bearer", async () => {
    const { app } = createFactoryCoordinatorSecretsRoutes({ db, platformSecret: SECRET });
    expect((await app.request(PATH, { method: "POST", body: "{}" })).status).toBe(400);
    expect((await fetchSecrets(app, { ...MAIN, runtimeSlot: "../x" }, handleToken())).status).toBe(400);
    expect((await fetchSecrets(app, MAIN, "short")).status).toBe(401);
    expect((await fetchSecrets(app, MAIN, handleToken("bob"))).status).toBe(401);
    const large = await app.request(PATH, { method: "POST", headers: runtimeHeaders(MAIN, handleToken()), body: "x".repeat(2048) });
    expect(large.status).toBe(413);
  });

  // Fault: a stolen handle token is used to poll for secrets without limit.
  it("rate-limits each machine", async () => {
    const limiter = createFactoryRateLimiter({ limit: 2, windowMs: 3_600_000 });
    const { app } = createFactoryCoordinatorSecretsRoutes({ db, platformSecret: SECRET, limiter, now: () => 1_000 });
    expect((await fetchSecrets(app, MAIN, handleToken())).status).toBe(200);
    expect((await fetchSecrets(app, MAIN, handleToken())).status).toBe(200);
    const limited = await fetchSecrets(app, MAIN, handleToken());
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: { code: "rate_limited" } });
  });

  // Fault: rotating the epoch does not change the secrets handed out.
  it("derives the secrets from the machine's current epoch", async () => {
    await db.executor.updateTable("user_machines").set({ runtime_token_epoch: 4 }).where("machine_id", "=", MAIN.machineId).execute();
    const { app } = createFactoryCoordinatorSecretsRoutes({ db, platformSecret: SECRET });
    const body = FactoryCoordinatorSecretsResponseSchema.parse(await (await fetchSecrets(app, MAIN, handleToken())).json());
    expect(body.runtimeTokenEpoch).toBe(4);
    expect(body.relaySecret).toBe(relaySecretFor({ ...MAIN, epoch: 4 }));
    expect(body.relaySecret).not.toBe(relaySecretFor(MAIN));
  });
});
