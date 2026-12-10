import { MISSION_WORKER_SOURCE_HEADER } from "@matrix-os/contracts/mission-worker-grant";
import { readMissionWorkerAdmission } from "../../packages/platform/src/public-api/mission-worker-admission.js";
import { EventEmitter } from "node:events";
import type { IncomingMessage, Server } from "node:http";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { Hono } from "hono";
import { createMatrixClient } from "@matrix-os/client";
import { createStreamReplayLog } from "@matrix-os/contracts/public-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route.js";
import { registerPublicApi, type PublicApiRegistration } from "../../packages/gateway/src/public-api/register.js";
import { clearStreamSources, registerStreamSource } from "../../packages/gateway/src/public-api/streams.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import { registerPlatformWebSocketUpgradeHandler } from "../../packages/platform/src/platform-websocket-upgrade.js";
import { cleanupProxyRoutingTest, JWT_SECRET, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const SECRET = "test-platform-routing-secret";
const HOST = "app.matrix-os.com";
const BUILD = "203.0.113.11";
const STREAM = "/api/v1/stream/terminal.events";
const REVOKE = "/api/internal/api-tokens/revoked";
const FLAGS = "studio_v2,studio_v2_api";
const ownerHeaders = { host: HOST, authorization: "Bearer clerk-session", "content-type": "application/json" };
const tlsConnect = vi.hoisted(() => vi.fn());
vi.mock("node:tls", async (original) => ({ ...await original<typeof import("node:tls")>(), connect: tlsConnect }));

class UpgradeTransport extends EventEmitter {
  writes: string[] = [];
  destroyed = false;
  get writable() { return !this.destroyed; }
  write(value: string) { this.writes.push(value); return true; }
  end(value: string) { this.write(value); this.destroy(); }
  pipe() { return this; }
  destroy() { this.destroyed = true; return this; }
}
let db: PlatformDB;
let ownerDb: Kysely<unknown> | undefined;
let gatewayRegistration: PublicApiRegistration | undefined;
let revocationWorker: ReturnType<typeof platform> | undefined;

beforeEach(async () => {
  db = await setupProxyRoutingTest();
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
});
afterEach(async () => {
  await revocationWorker?.shutdownApiTokenRevocations?.();
  revocationWorker = undefined;
  gatewayRegistration?.close();
  gatewayRegistration = undefined;
  await ownerDb?.destroy();
  ownerDb = undefined;
  clearStreamSources();
  unbindPublicApi();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await cleanupProxyRoutingTest(db);
});

function platform(env: NodeJS.ProcessEnv = {}, startApiTokenRevocationWorker = false) {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: SECRET,
    startApiTokenRevocationWorker,
    clerkAuth: createClerkAuth({ verifyToken: vi.fn(async (token) =>
      token === "clerk-session" ? { sub: "user_alice" } : token === "clerk-bob" ? { sub: "user_bob" } : null) }),
    env: { ...process.env, MATRIX_FLAGS: FLAGS, ...env },
  });
}

async function provision(handle: string, runtimeSlot: string, publicIPv4: string, clerkUserId = "user_alice", accessClerkUserIds?: string[]) {
  await insertUserMachine(db, {
    machineId: `m-${handle}`, handle, runtimeSlot, clerkUserId, publicIPv4, status: "running",
    ...(accessClerkUserIds ? { provisioningClass: "preview" as const, accessClerkUserIds } : {}),
    imageVersion: "v2026.12.01", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z",
  });
}

async function gateway() {
  ownerDb = new Kysely({ dialect: (await KyselyPGlite.create()).dialect });
  const app = new Hono();
  const machineToken = buildPlatformVerificationToken("alice-build", SECRET);
  app.use("*", authMiddleware(machineToken));
  gatewayRegistration = registerPublicApi(app, {
    env: { ...process.env, MATRIX_FLAGS: FLAGS, MATRIX_CLERK_USER_ID: "user_alice", MATRIX_RUNTIME_SLOT: "build", UPGRADE_TOKEN: machineToken },
    terminal: null, terminalOwnerIds: [], ownerDb: () => ownerDb ?? null,
  });
  const unsubscribe = vi.fn();
  const replay = createStreamReplayLog({ epoch: "route" });
  registerStreamSource("terminal.events", { log: () => replay, subscribe: () => unsubscribe });
  return { app, unsubscribe };
}

async function mint(app: ReturnType<typeof platform>, scopes?: string[]) {
  const created = await app.request("/api/tokens", {
    method: "POST", headers: ownerHeaders, body: JSON.stringify({
      name: "Build agent", computers: ["build"],
      ...(scopes ? { bundle: "custom", scopes } : { bundle: "read_only" }),
    }),
  });
  expect(created.status).toBe(201);
  return await created.json() as { token: { id: string }; secret: string };
}

function exchange(app: ReturnType<typeof platform>, secret: string) {
  return app.request("/api/tokens/exchange", {
    method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ token: secret }),
  });
}

async function accessToken(app: ReturnType<typeof platform>, secret: string) {
  const exchanged = await exchange(app, secret);
  expect(exchanged.status).toBe(200);
  return (await exchanged.json() as { accessToken: string }).accessToken;
}

function request(app: ReturnType<typeof platform>, path: string, jwt: string, method = "POST") {
  return app.request(path, { method, headers: { host: HOST, authorization: `Bearer ${jwt}`, "x-platform-user-id": "user_bob" } });
}

function terminalUpgrade() {
  const server = new EventEmitter();
  const entitlement = { runtimeProxyAllowed: true } as never;
  const verifyClerk = vi.fn(async (token: string) => token === "clerk-session" ? { sub: "user_alice" } : null);
  registerPlatformWebSocketUpgradeHandler({
    server: server as Server, app: { capturePlatformEvent: vi.fn() }, db,
    clerkAuth: createClerkAuth({ verifyToken: verifyClerk }),
    env: { NODE_ENV: "test", PLATFORM_JWT_SECRET: JWT_SECRET },
    platformSecret: SECRET, platformJwtSecret: JWT_SECRET, legacyContainerRoutingEnabled: false,
    customerVpsTls: { mode: "ca", resolvePins: async () => [] },
    codeServerPort: 8080, getRuntimeEntitlementDecision: () => entitlement,
    getRuntimeEntitlementDecisionForUser: async () => entitlement,
  });
  return async (token: string, cookie?: string, handle = "alice-build") => {
    const client = new UpgradeTransport();
    const upstream = new UpgradeTransport();
    tlsConnect.mockImplementation((_options, connected) => {
      queueMicrotask(connected);
      return upstream;
    });
    const req = {
      url: `/vm/${handle}/ws/app-os?${new URLSearchParams({ token })}`,
      method: "GET", headers: { host: HOST, upgrade: "websocket", cookie },
    };
    await server.listeners("upgrade")[0]!(req as IncomingMessage, client, Buffer.alloc(0));
    return { client, upstream, verifyClerk };
  };
}

describe("scoped tokens through the platform runtime proxy", () => {
  it.each([undefined, "__session=clerk-session"])("admits a read-only terminal upgrade with cookie %s", async (cookie) => {
    await provision("alice-build", "build", BUILD);
    const target = platform();
    const { secret } = await mint(target, ["terminal.observe"]);
    const jwt = await accessToken(target, secret);
    const { app: buildGateway } = await gateway();
    const attachment = gatewayRegistration!.handle.publicTerminal;
    const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
    buildGateway.get("/ws/app-os", async (c) => {
      const caller = attachment.resolve(c);
      if (!caller.ok) return c.json({ error: "Request refused" }, caller.status);
      const observe = caller.attach();
      const view = await observe.authorize("", "terminal.tab.attach", { ref, mode: "observe", cols: 80, rows: 24 });
      observe.finish("ok");
      const control = await caller.attach().authorize("", "terminal.tab.attach", { ref, mode: "control", cols: 80, rows: 24 });
      return c.json({ identity: caller.principal.source, view: view.ok, control: control.ok });
    });

    const { upstream, verifyClerk } = await terminalUpgrade()(jwt, cookie);
    expect(verifyClerk).not.toHaveBeenCalled();
    expect(upstream.writes).toHaveLength(1);
    const [line, ...rawHeaders] = upstream.writes[0]!.trimEnd().split("\r\n");
    const headers = new Headers(rawHeaders.map((raw) => [raw.slice(0, raw.indexOf(":")), raw.slice(raw.indexOf(":") + 1).trim()]));
    expect(headers.get("authorization")).toBe(`Bearer ${jwt}`);
    expect(headers.has("x-platform-verified")).toBe(false);
    expect(headers.has("x-platform-user-id")).toBe(false);
    const response = await buildGateway.request(line!.split(" ")[1]!, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ identity: "api-token", view: true, control: false });
  });

  it("rejects an invalid terminal query credential even with a Clerk cookie", async () => {
    await provision("alice-build", "build", BUILD);
    const { client, upstream } = await terminalUpgrade()("invalid", "__session=clerk-session");
    expect(client.writes).toEqual([expect.stringMatching(/^HTTP\/1\.1 401 /)]);
    expect(upstream.writes).toHaveLength(0);
  });

  it("pages only the owner's platform calls and computer denials through the SDK", async () => {
    await provision("alice-primary", "primary", "203.0.113.12");
    await provision("alice-build", "build", BUILD);
    const target = platform();
    const { secret, token } = await mint(target);
    const jwt = await accessToken(target, secret);
    expect((await request(target, "/api/v1/computers.list", jwt)).status).toBe(200);
    expect((await request(target, "/vm/alice-primary/api/v1/system.describe", jwt)).status).toBe(403);

    const activity = "/api/tokens/activity";
    expect((await request(target, activity, jwt, "GET")).status).toBe(401);
    expect((await target.request(`${activity}?before=9999999999999999999`, { headers: ownerHeaders })).status).toBe(400);
    expect((await target.request(`${activity}?limit=51`, { headers: ownerHeaders })).status).toBe(400);

    const client = (bearer: string) => createMatrixClient({
      platformUrl: `https://${HOST}`, auth: { kind: "bearer", token: bearer },
      fetch: async (url, init) => target.fetch(new Request(url, init)),
    });
    const alice = client("clerk-session");
    const first = await alice.tokens.platformActivity({ tokenId: token.id, limit: 1 });
    expect(first.items).toMatchObject([{
      source: "platform", tokenId: token.id, operation: "system.describe", computer: "primary", result: "denied", errorCode: "denied",
    }]);
    expect(first.nextBefore).toBe(first.items[0]?.id);
    const next = await alice.tokens.platformActivity({ before: first.nextBefore! });
    expect(next.items).toMatchObject([{ source: "platform", tokenId: token.id, operation: "computers.list", result: "ok" }]);
    expect(next.nextBefore).toBeNull();
    expect(await client("clerk-bob").tokens.platformActivity()).toEqual({ items: [], nextBefore: null });
  });

  it("accepts Electron's runtime selector on account-wide token activity", async () => {
    const target = platform();
    const response = await target.request("/api/tokens/activity?runtime=build&limit=1", { headers: ownerHeaders });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], nextBefore: null });
    expect((await target.request("/api/tokens/activity?runtime=build&unexpected=1", { headers: ownerHeaders })).status).toBe(400);
  });

  it("routes Electron's theme stream to the selected computer and strips its selector", async () => {
    await provision("alice-primary", "primary", "203.0.113.12");
    await provision("alice-build", "build", BUILD);
    const { app: buildGateway } = await gateway();
    const streamRoute = "/api/v1/stream/themes.events";
    const unsubscribe = vi.fn();
    const replay = createStreamReplayLog({ epoch: "themesBuild" });
    registerStreamSource("themes.events", { log: () => replay, subscribe: () => unsubscribe });
    const fetch = vi.fn((url: string, init?: RequestInit) => buildGateway.fetch(new Request(url, init)));
    vi.stubGlobal("fetch", fetch);

    const stream = await platform().request(`${streamRoute}?runtime=build`, { headers: ownerHeaders });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    await stream.body?.cancel();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`https://${BUILD}:443${streamRoute}`]);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("binds Board reader admission to the selected source, caller and requested goal at ingress", async () => {
    await provision("alice-build", "build", BUILD);
    const target = platform();
    const { secret, token } = await mint(target);
    const access = await accessToken(target, secret);
    const query = { operation: "agents.goals.get" as const, runtimeSlot: "build", goalId: "goal-a" };
    const seen: Array<{ machineId: string; slot: string; owner: string; tokenId: string | null }> = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const ticket = new Headers(init.headers).get(MISSION_WORKER_SOURCE_HEADER) ?? "";
      const admission = await readMissionWorkerAdmission(ticket, SECRET, query);
      if (!admission) throw new Error("Missing Board source admission");
      expect(await readMissionWorkerAdmission(ticket, SECRET, { ...query, goalId: "other" })).toBeNull();
      seen.push({ owner: admission.sub, machineId: admission.machineId, slot: admission.slot,
        tokenId: admission.caller.kind === "token" ? admission.caller.tokenId : null });
      return Response.json({ ok: true });
    });
    for (const bearer of ["clerk-session", access]) {
      const response = await target.fetch(new Request(`https://${HOST}/vm/alice-build/~runtime/build/api/v1/agents.goals.get`, {
        method: "POST", headers: { ...ownerHeaders, authorization: `Bearer ${bearer}`, [MISSION_WORKER_SOURCE_HEADER]: "inbound-fixture" },
        body: JSON.stringify({ goalId: query.goalId }),
      }));
      expect(response.status).toBe(200);
    }
    const source = { owner: "user_alice", machineId: "m-alice-build", slot: "build" };
    expect(seen).toEqual([{ ...source, tokenId: null }, { ...source, tokenId: token.id }]);
  });

  it("keeps the internal API namespace out of both owner-session proxies", async () => {
    await provision("alice-build", "build", BUILD);
    const target = platform();
    const upstream = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const send = (path: string, method: string) => target.fetch(new Request(`https://${HOST}${path}`, {
      method, headers: ownerHeaders,
    }));

    for (const prefix of ["", "/vm/alice-build"]) {
      for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        expect.soft((await send(`${prefix}/api/internal/fixture`, method)).status, `${method} ${prefix}`).toBe(404);
      }
      for (const path of ["//api/internal", "/%2Fapi%2Finternal/fixture", "/api/./internal/fixture", "/api/%252Finternal/fixture"]) {
        expect.soft((await send(`${prefix}${path}`, "POST")).status, `${prefix}${path}`).toBe(404);
      }
    }
    expect(upstream).not.toHaveBeenCalled();
    expect((await send("/api/internal-facing", "GET")).status).toBe(200);
  });

  it.each(["/vm/alice-build", ""])("extends only the install preview deadline on route prefix %j", async (prefix) => {
    await provision("alice-build", "build", BUILD);
    const target = platform();
    const controller = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout");
    const preview = `${prefix}/api/v1/views.install.preview`;
    const upstream = Promise.withResolvers<AbortSignal>();
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => {
      upstream.resolve(init.signal!);
      return Promise.resolve(Response.json({ ok: true }));
    }));
    const response = await target.request(preview, { method: "POST", headers: ownerHeaders, body: "{}", signal: controller.signal });
    expect(response.status).toBe(200);
    expect(deadline).toHaveBeenCalledWith(57_000);
    const signal = await upstream.promise;
    controller.abort();
    expect(signal.aborted).toBe(true);

    deadline.mockClear();
    await target.request(`${prefix}/api/v1/views.list`, { method: "POST", headers: ownerHeaders, body: "{}" });
    expect(deadline).toHaveBeenCalledWith(30_000);
    expect(deadline).not.toHaveBeenCalledWith(57_000);
  });

  it("uses the exchanged bearer for owned computer calls and streams and denies other machines", async () => {
    await provision("alice-build", "build", BUILD);
    await provision("alice-primary", "primary", "203.0.113.12");
    await provision("bob-build", "build", "203.0.113.13", "user_bob", ["user_alice"]);
    const platformApp = platform();
    const { app: buildGateway } = await gateway();
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(new URL(url).hostname).toBe(BUILD);
      const response = await buildGateway.fetch(new Request(url, init));
      const headers = new Headers(response.headers);
      headers.set("set-cookie", "matrix_app_session__alice_build=upstream; Path=/");
      return new Response(response.body, { status: response.status, headers });
    });
    vi.stubGlobal("fetch", fetch);
    const { secret } = await mint(platformApp);
    const jwt = await accessToken(platformApp, secret);
    const scopedHeaders = {
      host: HOST,
      authorization: `Bearer ${jwt}`,
      cookie: "__session=clerk-session; matrix_app_session__alice_build=inbound",
      "x-platform-user-id": "user_bob",
      "x-platform-verified": "inbound-owner-proof",
      "x-matrix-verified-human-device": "inbound-device-proof",
      "x-matrix-native-app-session": "1",
    };
    const call = await platformApp.request("/vm/alice-build/api/v1/system.describe", { method: "POST", headers: scopedHeaders });
    expect(call.status).toBe(200);
    expect(call.headers.has("set-cookie")).toBe(false);
    expect(await call.json()).toMatchObject({ ok: true });
    const stream = await platformApp.request(`/vm/alice-build${STREAM}`, { headers: scopedHeaders });
    expect(stream.status).toBe(200);
    expect(stream.headers.has("set-cookie")).toBe(false);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(stream.headers.get("x-accel-buffering")).toBe("no");
    await stream.body?.cancel();

    const routed = fetch.mock.calls.filter(([url]) => new URL(url).pathname.startsWith("/api/v1/"));
    expect(routed).toHaveLength(2);
    for (const [, init] of routed) {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${jwt}`);
      for (const name of ["cookie", "x-platform-user-id", "x-platform-verified", "x-matrix-verified-human-device", "x-matrix-native-app-session"]) {
        expect(headers.has(name), name).toBe(false);
      }
    }
    expect((await request(platformApp, "/vm/alice-primary/api/v1/system.describe", jwt)).status).toBe(403);
    expect((await request(platformApp, "/vm/bob-build/api/v1/system.describe", jwt)).status).toBe(404);
    const tampered = jwt.replace(/\.[^.]+$/, ".invalid");
    expect((await request(platformApp, "/vm/alice-build/api/v1/system.describe", tampered)).status).toBe(401);
    expect((await request(platformApp, "/vm/alice-build/api/system/info", jwt, "GET")).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("delivers an owner revocation to the machine's gateway and closes its live token stream", async () => {
    await provision("alice-build", "build", BUILD);
    await provision("bob-build", "build", "203.0.113.13", "user_bob");
    const platformApp = revocationWorker = platform({}, true);
    const { app: buildGateway, unsubscribe } = await gateway();
    const { secret, token } = await mint(platformApp);
    const jwt = await accessToken(platformApp, secret);
    const stream = await buildGateway.request(STREAM, { headers: { authorization: `Bearer ${jwt}` } });
    expect(stream.status).toBe(200);
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      return (new URL(url).hostname === BUILD ? buildGateway : platformApp).fetch(new Request(url, init));
    });
    vi.stubGlobal("fetch", fetch);

    expect((await platformApp.request(`/api/tokens/${token.id}`, { method: "DELETE", headers: ownerHeaders })).status).toBe(200);
    await vi.waitFor(() => {
      expect(fetch.mock.calls.map(([url]) => new URL(url).href)).toEqual([`https://${BUILD}${REVOKE}`]);
      expect(unsubscribe).toHaveBeenCalledOnce();
    }, { timeout: 5_000 });
    expect(await stream.text()).toBe("");
    expect((await buildGateway.request(STREAM, { headers: { authorization: `Bearer ${jwt}` } })).status).toBe(401);
  });

  it("withholds production access JWTs if the dedicated signing key is absent or invalid", async () => {
    const { secret } = await mint(platform());
    for (const key of [undefined, "invalid"]) {
      const prod = platform({ NODE_ENV: "production", PLATFORM_API_SIGNING_KEY: key });
      expect((await exchange(prod, secret)).status).toBe(503);
    }
  });
});
