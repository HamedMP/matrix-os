import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MobileActionResultSchema, PushApprovalPayloadSchema } from "../../../packages/contracts/src/mobile.js";
import { createPushTokenStore } from "../../../packages/gateway/src/notifications/push-tokens.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import type { MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { createActionTokenStore, createDeviceStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import type { ApprovalDecideInput, ApprovalDecisionPort } from "../../../packages/gateway/src/mobile/approval-port.js";
import { computeDeviceProof, sha256Hex } from "../../../packages/gateway/src/mobile/device-proof.js";
import { createMobileFeatureGate } from "../../../packages/gateway/src/mobile/feature-gate.js";
import { createRateLimiter } from "../../../packages/gateway/src/mobile/rate-limit.js";
import { registerMobileRoutes } from "../../../packages/gateway/src/mobile/routes.js";
import { createMobileServices, type MobileServices } from "../../../packages/gateway/src/mobile/services.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const PUSH_TOKEN = "ExponentPushToken[device-1]";
const SECRET = Buffer.alloc(32, 9);
const ON = createMobileFeatureGate({ MATRIX_FLAGS: "studio_v2,studio_v2_mobile,ws17_push_actions" });
const OFF = createMobileFeatureGate({ MATRIX_FLAGS: "studio_v2,studio_v2_mobile" });

/** A fake WS-4 writer with the APR-3 CAS and the APR-8 clientRequestId dedupe. */
function fakePort() {
  let decided: { decision: ApprovalDecideInput["decision"]; clientRequestId: string } | null = null;
  const applies: string[] = [];
  let failNext = false;
  const port: ApprovalDecisionPort = {
    async decide(input) {
      if (failNext) {
        failNext = false;
        throw new Error("crash before apply");
      }
      if (decided) {
        if (decided.clientRequestId === input.clientRequestId) return { outcome: decided.decision, revision: 2, decidedAt: "t", replayed: true };
        throw Object.assign(new Error("stale_approval"), { code: "stale_approval", detail: { approval: { decision: decided.decision, state: "applied" } } });
      }
      decided = { decision: input.decision, clientRequestId: input.clientRequestId };
      applies.push(input.decision);
      return { outcome: input.decision, revision: 2, decidedAt: "t", replayed: false };
    },
  };
  return { port, applies, failOnce: () => { failNext = true; }, decideInApp: (decision: ApprovalDecideInput["decision"]) => port.decide({ approvalId: "apr_1", revision: 3, decision, actionDigest: "d".repeat(64), sessionGeneration: "2", clientRequestId: randomUUID(), actor: { kind: "human", via: "studio" } }) };
}

describe("POST /api/mobile/actions (spec 2794 §6)", () => {
  let db: Kysely<NotificationDatabase>;
  let services: MobileServices;
  let app: Hono;
  let fake: ReturnType<typeof fakePort>;
  let clock = Date.now();
  let portAvailable = true;

  async function setup(gate = ON) {
    const pglite = await createTestPGlite();
    db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db);
    await db.insertInto("notification_push_tokens").values({ token: PUSH_TOKEN, owner_id: "owner_a", platform: "ios", created_at: new Date(), last_seen_at: new Date() }).execute();
    fake = fakePort();
    services = createMobileServices({ ownerDb: db as unknown as Kysely<unknown>, approvals: () => (portAvailable ? fake.port : null), ownerIds: ["owner_a"], handle: "alice", gate, now: () => clock });
    await services.ready;
    app = new Hono();
    app.use(async (c, next) => {
      if (c.req.path !== "/api/mobile/actions") {
        markAuthContextReady(c);
        setPlatformVerifiedPrincipal(c, c.req.header("x-test-user") ?? "owner_a");
      }
      await next();
    });
    services.register(app);
  }

  beforeEach(() => {
    clock = Date.now();
    portAvailable = true;
  });
  afterEach(async () => {
    await services.close();
    await db.destroy();
  });

  async function registerDevice(capabilities: string[] = ["actions_v1"], user = "owner_a") {
    return app.request("/api/mobile/devices/capabilities", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-test-user": user },
      body: JSON.stringify({ pushTokenHash: sha256Hex(PUSH_TOKEN), capabilities, appBuild: "58.2", deviceSecret: SECRET.toString("base64url") }),
    });
  }

  async function pushToken(diffLines = 12) {
    const decoration = await services.decoratePush({
      ownerId: "owner_a",
      pushToken: PUSH_TOKEN,
      approval: { binding: { approvalId: "apr_1", revision: 3, actionDigest: "d".repeat(64), sessionGeneration: "2" }, diffLines, humanDecidable: true, expiresAt: clock + 120_000 },
    });
    return decoration;
  }

  function act(token: string, decision: "approve" | "deny", over: Partial<{ proof: string; issuedAt: number; clientRequestId: string }> = {}) {
    const clientRequestId = over.clientRequestId ?? randomUUID();
    const issuedAt = over.issuedAt ?? clock;
    const proof = over.proof ?? computeDeviceProof(SECRET, sha256Hex(token), decision, clientRequestId, issuedAt);
    return app.request("/api/mobile/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, decision, clientRequestId, issuedAt, proof }),
    });
  }

  it("decorates a push for an actions_v1 device and the real output parses as the phone's payload", async () => {
    await setup();
    expect((await registerDevice()).status).toBe(200);
    const decoration = await pushToken();
    expect(decoration.categoryId).toBe("matrix.approval");
    expect(decoration.threadId).toBe("alice:primary");
    expect(PushApprovalPayloadSchema.parse(JSON.parse(JSON.stringify(decoration.mobileAction)))).toMatchObject({ approvalId: "apr_1", revision: 3 });
  });

  it("never mints for an old app, a long diff, or with the flag off", async () => {
    await setup();
    await registerDevice(["widget_v1"]);
    expect((await pushToken()).mobileAction).toBeUndefined();
    await registerDevice(["actions_v1"]);
    expect((await pushToken(201)).mobileAction).toBeUndefined();
    expect((await pushToken(200)).mobileAction).toBeDefined();
  });

  it("applies once; a retry reads applied again and the other button reads what won", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const first = await act(token, "approve");
    expect(first.status).toBe(200);
    expect(MobileActionResultSchema.parse(await first.json())).toEqual({ result: "applied" });
    const again = await act(token, "approve");
    expect(await again.json()).toEqual({ result: "applied" });
    expect(await (await act(token, "deny")).json()).toEqual({ result: "already_decided", decision: "approve" });
    expect(fake.applies).toEqual(["allow_once"]);
  });

  it("lets only one of Approve and Deny win on one token", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const [a, b] = await Promise.all([act(token, "approve"), act(token, "deny")]);
    const bodies = [await a.json(), await b.json()];
    expect(bodies.filter((body) => body.result === "applied")).toHaveLength(1);
    expect(fake.applies).toHaveLength(1);
  });

  it("an in-app decision first makes the push action read the real outcome", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    await fake.decideInApp("deny");
    expect(await (await act(token, "approve")).json()).toEqual({ result: "already_decided", decision: "deny" });
    // Repeating the push action never turns into "Approved".
    expect(await (await act(token, "approve")).json()).toEqual({ result: "already_decided", decision: "deny" });
    expect(fake.applies).toEqual(["deny"]);
  });

  it("an approval answered and then reopened elsewhere reads changed, never already answered (Codex run 4 P1-4)", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    // Desktop answered and then undid it: WS-4 refuses the old revision and returns the newer pending approval.
    const decide = vi.spyOn(fake.port, "decide").mockRejectedValue(Object.assign(new Error("stale_approval"), {
      code: "stale_approval", detail: { approval: { state: "pending", decision: null, revision: 5 } },
    }));
    const first = MobileActionResultSchema.parse(await (await act(token, "approve")).json());
    expect(first).toEqual({ result: "changed" });
    // The old token is retired: a retry reads the same outcome without asking WS-4 again.
    expect(await (await act(token, "approve")).json()).toEqual({ result: "changed" });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("a crash between claim and decide retries with the same decision and applies once", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    fake.failOnce();
    expect((await act(token, "approve")).status).toBe(503);
    // Approve is claimed but has not applied: Deny is told to try again, not that Approve won.
    expect((await act(token, "deny")).status).toBe(503);
    expect(await (await act(token, "approve")).json()).toEqual({ result: "applied" });
    expect(await (await act(token, "deny")).json()).toEqual({ result: "already_decided", decision: "approve" });
    expect(fake.applies).toEqual(["allow_once"]);
  });

  it("rejects a wrong proof, another decision's proof and a stale issuedAt with a generic 401", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const wrong = await act(token, "approve", { proof: "A".repeat(43) });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "unauthorized" });
    const id = randomUUID();
    const denyProof = computeDeviceProof(SECRET, sha256Hex(token), "deny", id, clock);
    expect((await act(token, "approve", { proof: denyProof, clientRequestId: id })).status).toBe(401);
    expect((await act(token, "approve", { issuedAt: clock - 6 * 60_000 })).status).toBe(401);
    expect((await act("B".repeat(43), "approve")).status).toBe(401);
    expect(fake.applies).toEqual([]);
  });

  const outstandingTokens = async () => (await (db as unknown as Kysely<MobileDatabase>).selectFrom("mobile_action_tokens").select("token_hash").where("consumed_at", "is", null).execute()).length;

  it("refuses a removed push device with the generic 401 and drops its outstanding tokens (Codex P0-2)", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const second = (await pushToken()).mobileAction!.actionToken;
    const decide = vi.spyOn(fake.port, "decide");
    // Sign-out on the phone: the notifications module removes the delivery registration.
    await createPushTokenStore(db).unregister({ identity: PUSH_TOKEN, ownerId: "owner_a" });
    const refused = await act(token, "approve");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "unauthorized" });
    expect(decide).not.toHaveBeenCalled();
    // The refusal invalidates every notification still outstanding on that device.
    expect(await outstandingTokens()).toBe(0);
    // The same push token registering again does not bring the old notifications back.
    await db.insertInto("notification_push_tokens").values({ token: PUSH_TOKEN, owner_id: "owner_a", platform: "ios", created_at: new Date(), last_seen_at: new Date() }).execute();
    expect((await act(second, "deny")).status).toBe(401);
    expect(decide).not.toHaveBeenCalled();
    expect(fake.applies).toEqual([]);
  });

  it("a push token removed and registered again cannot use its earlier notifications; a new one works (Codex run 2 P0-3)", async () => {
    await setup();
    await registerDevice();
    const old = (await pushToken()).mobileAction!.actionToken;
    const decide = vi.spyOn(fake.port, "decide");
    // Sign out and sign in again before any request could notice the gap.
    const push = createPushTokenStore(db);
    await push.unregister({ identity: PUSH_TOKEN, ownerId: "owner_a" });
    await push.register({ token: PUSH_TOKEN, platform: "ios", ownerId: "owner_a", seenAt: new Date(clock + 5_000), maxPerOwner: 8 });
    const refused = await act(old, "approve");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "unauthorized" });
    expect(decide).not.toHaveBeenCalled();
    expect(await pushToken()).toEqual({ threadId: "alice:primary" });
    expect((await registerDevice()).status).toBe(200);
    const fresh = (await pushToken()).mobileAction!.actionToken;
    expect(await (await act(fresh, "approve")).json()).toEqual({ result: "applied" });
    expect(fake.applies).toEqual(["allow_once"]);
  });

  it.each(["secret rotation", "capability removal"] as const)("refuses a tap if %s commits before its claim", async (change) => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const mobileDb = db as unknown as Kysely<MobileDatabase>;
    const tokens = createActionTokenStore({ db: mobileDb, now: () => clock });
    const devices = createDeviceStore({ db: mobileDb, now: () => clock });
    app = new Hono();
    registerMobileRoutes(app, {
      tokens: {
        ...tokens,
        async claim(...args) {
          expect(await devices.upsert({
            ownerId: "owner_a",
            tokenHash: sha256Hex(PUSH_TOKEN),
            capabilities: change === "capability removal" ? [] : ["actions_v1"],
            deviceSecret: change === "secret rotation" ? Buffer.alloc(32, 3) : SECRET,
            appBuild: "58.2",
          })).toBe("saved");
          return tokens.claim(...args);
        },
      },
      devices,
      approvals: () => fake.port,
      gate: ON,
      perToken: createRateLimiter({ limit: 10, windowMs: 60_000 }),
      perOwner: createRateLimiter({ limit: 60, windowMs: 60_000 }),
      ownerIds: ["owner_a"],
      isClosed: () => false,
      now: () => clock,
    });

    const response = await act(token, "approve");

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fake.applies).toEqual([]);
    await expect(tokens.lookup(sha256Hex(token))).resolves.toMatchObject({ claimedDecision: null });
  });

  const setPlatform = (platform: string) => db.updateTable("notification_push_tokens").set({ platform }).where("token", "=", PUSH_TOKEN).execute();

  it("sends an Android registration a plain push, even with an older actions_v1 grant (Codex run 2 P0-4)", async () => {
    await setup();
    await setPlatform("android");
    // The grant an earlier Android build registered is still on the computer.
    expect((await registerDevice(["actions_v1"])).status).toBe(200);
    const decoration = await pushToken();
    expect(decoration.mobileAction).toBeUndefined();
    expect(decoration.categoryId).toBeUndefined();
    expect(decoration.threadId).toBe("alice:primary");
    expect(await outstandingTokens()).toBe(0);
  });

  it("refuses an action whose registration is not iOS when it is used (Codex run 2 P0-4)", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const decide = vi.spyOn(fake.port, "decide");
    await setPlatform("android");
    const refused = await act(token, "approve");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "unauthorized" });
    expect(decide).not.toHaveBeenCalled();
    expect(fake.applies).toEqual([]);
  });

  it("does not count another owner's registration of the same push token (Codex P0-2)", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const decide = vi.spyOn(fake.port, "decide");
    await db.updateTable("notification_push_tokens").set({ owner_id: "owner_b" }).where("token", "=", PUSH_TOKEN).execute();
    const refused = await act(token, "approve");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "unauthorized" });
    expect(decide).not.toHaveBeenCalled();
  });

  it("keeps a registered device's tokens when a request fails its proof", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    expect((await act(token, "approve", { proof: "A".repeat(43) })).status).toBe(401);
    expect(await outstandingTokens()).toBe(1);
    expect(await (await act(token, "approve")).json()).toEqual({ result: "applied" });
  });

  it("answers 503 unavailable with the flag off or without the WS-4 port, never 404", async () => {
    await setup(OFF);
    await registerDevice();
    expect((await act("C".repeat(43), "approve")).status).toBe(503);
    await services.close();
    await db.destroy();
    await setup(ON);
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    portAvailable = false;
    const response = await act(token, "approve");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("rate limits 10 a minute per token and caps the body at 1 KiB", async () => {
    await setup();
    await registerDevice();
    const token = (await pushToken()).mobileAction!.actionToken;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await act(token, "approve", { proof: "A".repeat(43) })).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    const big = await app.request("/api/mobile/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pad: "x".repeat(2048) }) });
    expect(big.status).toBe(400);
  });

  it("invalid proofs do not spend the owner's quota: a valid tap from the owner's other phone goes through (Codex run 2 P1-5)", async () => {
    await setup();
    await registerDevice();
    const otherPush = "ExponentPushToken[device-2]";
    const otherSecret = Buffer.alloc(32, 4);
    await db.insertInto("notification_push_tokens").values({ token: otherPush, owner_id: "owner_a", platform: "ios", created_at: new Date(), last_seen_at: new Date() }).execute();
    const registered = await app.request("/api/mobile/devices/capabilities", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushTokenHash: sha256Hex(otherPush), capabilities: ["actions_v1"], appBuild: "58.2", deviceSecret: otherSecret.toString("base64url") }),
    });
    expect(registered.status).toBe(200);
    // Leaked push payloads of the first phone: seven tokens, ten wrong proofs each (the per-token limit).
    const wrong: number[] = [];
    for (let t = 0; t < 7; t += 1) {
      const leaked = (await pushToken()).mobileAction!.actionToken;
      for (let i = 0; i < 10; i += 1) wrong.push((await act(leaked, "approve", { proof: "A".repeat(43) })).status);
    }
    const decoration = await services.decoratePush({
      ownerId: "owner_a",
      pushToken: otherPush,
      approval: { binding: { approvalId: "apr_1", revision: 3, actionDigest: "d".repeat(64), sessionGeneration: 2 }, diffLines: 12, humanDecidable: true, expiresAt: clock + 120_000 },
    });
    const token = decoration.mobileAction!.actionToken;
    const clientRequestId = randomUUID();
    const tap = await act(token, "approve", { clientRequestId, proof: computeDeviceProof(otherSecret, sha256Hex(token), "approve", clientRequestId, clock) });
    expect(tap.status).toBe(200);
    expect(await tap.json()).toEqual({ result: "applied" });
    expect(wrong).toEqual(Array.from({ length: 70 }, () => 401));
  });

  it("still limits an owner to 60 proven actions a minute", async () => {
    await setup();
    await registerDevice();
    const statuses: number[] = [];
    for (let t = 0; t < 7; t += 1) {
      const token = (await pushToken()).mobileAction!.actionToken;
      for (let i = 0; i < 10; i += 1) statuses.push((await act(token, "approve")).status);
    }
    expect(statuses.slice(0, 60)).toEqual(Array.from({ length: 60 }, () => 200));
    expect(statuses.slice(60)).toEqual(Array.from({ length: 10 }, () => 429));
    expect(fake.applies).toEqual(["allow_once"]);
  });

  it("registers capabilities only for the owner's own push token; others get 404", async () => {
    await setup();
    expect((await registerDevice(["actions_v1"], "someone_else")).status).toBe(404);
    expect((await registerDevice(["actions_v1"])).status).toBe(200);
    const unknown = await app.request("/api/mobile/devices/capabilities", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushTokenHash: "0".repeat(64), capabilities: [], appBuild: "1", deviceSecret: SECRET.toString("base64url") }),
    });
    expect(unknown.status).toBe(400);
  });

  it("after close(), requests get 503 and the device secret is never returned", async () => {
    await setup();
    const saved = await registerDevice();
    expect(JSON.stringify(await saved.json())).not.toContain(SECRET.toString("base64url"));
    await services.close();
    expect((await act("D".repeat(43), "approve")).status).toBe(503);
    expect((await registerDevice()).status).toBe(503);
  });
});

import { runStudioV2Modules, STUDIO_V2_MODULES } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { startMobileStudio } from "../../../packages/gateway/src/mobile/studio.js";

describe("mobile routes without an owner database (Greptile #4133)", () => {
  it("answer 503 unavailable instead of looking missing", async () => {
    const services = createMobileServices({ ownerDb: null, approvals: () => null, ownerIds: ["owner_a"], handle: "alice", gate: createMobileFeatureGate({ MATRIX_FLAGS: "studio_v2,studio_v2_mobile,ws17_push_actions" }) });
    const app = new Hono();
    services.register(app);
    const action = await app.request("/api/mobile/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(action.status).toBe(503);
    expect(await action.json()).toEqual({ error: "unavailable" });
    const capabilities = await app.request("/api/mobile/devices/capabilities", { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(capabilities.status).toBe(503);
    await services.close();
  });
});

describe("WS-17 Studio v2 gateway module (D18)", () => {
  it("keeps pushes plain and stops mobile sweepers when mobile startup finishes after route sealing", async () => {
    const pglite = await createTestPGlite();
    const db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    const app = new Hono();
    const setDecorator = vi.fn();
    const log = vi.fn();
    const setSweep = vi.spyOn(globalThis, "setInterval");
    const clearSweep = vi.spyOn(globalThis, "clearInterval");
    const { promise: waitForSchema, resolve: releaseSchema } = Promise.withResolvers<void>();
    const { promise: waitForStart, resolve: finishStart } = Promise.withResolvers<void>();
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, "transaction").mockImplementation(() => {
      const builder = transaction();
      const execute = builder.execute.bind(builder);
      vi.spyOn(builder, "execute").mockImplementation(async (callback) => {
        await waitForSchema;
        return execute(callback);
      });
      return builder;
    });
    const ctx = { app, env: {}, ownerKysely: db, ownerIds: ["owner_a"], handle: "alice", pushAdapter: { setDecorator } };
    try {
      const result = await runStudioV2Modules(ctx as never, [{
        id: "ws17-mobile",
        start: (context, app) => startMobileStudio({ ...context, app }).finally(finishStart),
      }], { log, startTimeoutMs: 20 });
      expect(result.failed).toEqual(["ws17-mobile"]);
      releaseSchema();
      await waitForStart;
      const sweepTimers = setSweep.mock.results.map(({ value }) => value);
      expect(sweepTimers).toHaveLength(3);
      expect(setDecorator).not.toHaveBeenCalled();
      for (const timer of sweepTimers) expect(clearSweep).toHaveBeenCalledWith(timer);
      expect((await app.request("/api/mobile/actions", { method: "POST" })).status).toBe(404);
      await result.close();
    } finally {
      releaseSchema();
      // The red case leaves live sweep timers. Clean up the observed timers in either case.
      for (const { value } of setSweep.mock.results) clearInterval(value);
      setSweep.mockRestore();
      clearSweep.mockRestore();
      await db.destroy();
    }
  });

  it("is listed once and mounts its routes, then closes them and the push decorator", async () => {
    expect(STUDIO_V2_MODULES.filter((module) => module.id === "ws17-mobile")).toHaveLength(1);
    const pglite = await createTestPGlite();
    const db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db);
    const app = new Hono();
    const decorators: unknown[] = [];
    const provided = new Map<string, unknown>();
    const ports = { provide: (port: { id: string }, value: unknown) => provided.set(port.id, value), get: (port: { id: string }) => provided.get(port.id) ?? null };
    const ctx = { app, env: { MATRIX_FLAGS: "studio_v2,studio_v2_mobile,ws17_push_actions" }, ownerKysely: db, kysely: null, ownerIds: ["owner_a"], handle: "alice", ports, pushAdapter: { setDecorator: (d: unknown) => decorators.push(d) } };
    const handle = await startMobileStudio(ctx as never);
    expect(typeof decorators[0]).toBe("function");
    const noPort = await app.request("/api/mobile/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(noPort.status).toBe(503);
    // WS-4 provides its port after this module started; the decorator reads it lazily.
    const approvalForPush = vi.fn(async () => null);
    ports.provide({ id: "agents.approvals" }, { decide: vi.fn(), approvalForPush });
    const decorate = decorators[0] as (input: { ownerId: string; pushToken: string; attention: unknown }) => Promise<unknown>;
    await decorate({ ownerId: "owner_a", pushToken: "t", attention: { id: "x" } });
    expect(approvalForPush).toHaveBeenCalledWith({ id: "x" });
    await handle.close?.();
    expect(decorators.at(-1)).toBeNull();
    await db.destroy();
  });
});
