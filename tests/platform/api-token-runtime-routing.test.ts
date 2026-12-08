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
import { cleanupProxyRoutingTest, JWT_SECRET, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const SECRET = "test-platform-routing-secret";
const HOST = "app.matrix-os.com";
const BUILD = "203.0.113.11";
const STREAM = "/api/v1/stream/terminal.events";
const REVOKE = "/api/internal/api-tokens/revoked";
const FLAGS = "studio_v2,studio_v2_api";
const ownerHeaders = { host: HOST, authorization: "Bearer clerk-session", "content-type": "application/json" };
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

async function mint(app: ReturnType<typeof platform>) {
  const created = await app.request("/api/tokens", {
    method: "POST", headers: ownerHeaders, body: JSON.stringify({ name: "Build agent", bundle: "read_only", computers: ["build"] }),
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

describe("scoped tokens through the platform runtime proxy", () => {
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

  it("gives only the explicit install preview route a longer deadline and forwards abort", async () => {
    await provision("alice-build", "build", BUILD);
    const target = platform();
    const controller = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout");
    const preview = "/vm/alice-build/api/v1/views.install.preview";
    const upstream = Promise.withResolvers<AbortSignal>();
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => {
      upstream.resolve(init.signal!);
      return Promise.resolve(Response.json({ ok: true }));
    }));
    await target.request(preview, { method: "POST", headers: ownerHeaders, body: "{}", signal: controller.signal });
    expect(deadline).toHaveBeenCalledWith(57_000);
    const signal = await upstream.promise;
    controller.abort();
    expect(signal.aborted).toBe(true);

    deadline.mockClear();
    await target.request("/vm/alice-build/api/v1/views.list", { method: "POST", headers: ownerHeaders, body: "{}" });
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
      return buildGateway.fetch(new Request(url, init));
    });
    vi.stubGlobal("fetch", fetch);
    const { secret } = await mint(platformApp);
    const jwt = await accessToken(platformApp, secret);
    const call = await request(platformApp, "/vm/alice-build/api/v1/system.describe", jwt);
    expect(call.status).toBe(200);
    expect(await call.json()).toMatchObject({ ok: true });
    const stream = await request(platformApp, `/vm/alice-build${STREAM}`, jwt, "GET");
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(stream.headers.get("x-accel-buffering")).toBe("no");
    await stream.body?.cancel();

    const routed = fetch.mock.calls.filter(([url]) => new URL(url).pathname.startsWith("/api/v1/"));
    expect(routed).toHaveLength(2);
    for (const [, init] of routed) {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${jwt}`);
      expect(new Headers(init?.headers).has("x-platform-user-id")).toBe(false);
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
