import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtemp, rm, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import pg from "pg";
import { sql } from "kysely";
import { runPlatformStartupMigrations } from "../../packages/platform/src/database/run-migrations.js";
import { registerPlatformWebSocketUpgradeHandler } from "../../packages/platform/src/platform-websocket-upgrade.js";
import { afterAll, expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { createGmailOwnerSessionVerifier } from "../../packages/platform/src/internal-integration-route-registration.js";
import { createJourneyUserResolver } from "../../packages/platform/src/journey-routes.js";
import { createApp } from "../../packages/platform/src/main.js";
import { verifySyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { requestDeviceCode, pollForToken } from "../../packages/sync-client/src/auth/oauth.js";
import { authFilePathForProfile, loadProfileAuth, clearProfileAuth } from "../../packages/sync-client/src/auth/token-store.js";
import { createDaemonAuthFileAccessors } from "../../packages/sync-client/src/daemon/index.js";
import { createIpcHandler } from "../../packages/sync-client/src/daemon/ipc-handler.js";
import { commitFiles } from "../../packages/sync-client/src/daemon/r2-client.js";
import { createMcpProfileContext } from "../../packages/sync-client/src/mcp/profile-context.js";
import { createNativePlatformFixtureManager } from "./native-platform-db-test-helper.js";
import { JWT_SECRET, stubOrchestrator } from "./proxy-routing-test-utils.js";

// Keep the real production pg INT8 parser. The default test parser converts
// timestamps to numbers before the API has a chance to serialize them.
const fixtures = createNativePlatformFixtureManager({
  createPool: options => new pg.Pool({ ...options, types: undefined }),
});
const { createTestPlatformDb, destroyTestPlatformDb } = fixtures;
afterAll(() => fixtures.shutdown(), 120_000);
const tls = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:tls", async original => ({ ...await original<typeof import("node:tls")>(), connect: tls.connect }));

const config = { platformUrl: "https://app.matrix-os.com", clientId: "matrixos-cli" };

async function approveLogin(app: ReturnType<typeof createApp>, dir: string, renewable = false, offered = renewable, beforePoll?: () => void) {
  const key = renewable ? generateKeyPairSync("ed25519") : undefined;
  const code = await requestDeviceCode(config, key?.publicKey.export({ format: "jwk" }).x);
  const page = await app.request("/auth/device?user_code=" + code.userCode);
  expect((await page.text()).includes("30 days")).toBe(offered);
  const csrf = page.headers.get("set-cookie")?.match(/device_csrf=([^;]+)/)?.[1] ?? "";
  const approval = await app.request("/auth/device/approve", {
    method: "POST",
    headers: {
      authorization: "Bearer clerk-test",
      cookie: "device_csrf=" + csrf,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ userCode: code.userCode, csrf, runtimeSlot: "primary" }).toString(),
  });
  expect(approval.status).toBe(200);
  beforePoll?.();
  return pollForToken(config, code.deviceCode, 0, code.expiresIn, authFilePathForProfile("cloud", dir), key?.privateKey);
}

async function scenario(run: (ctx: {
  app: ReturnType<typeof createApp>;
  dir: string;
  rollout: { value: boolean | undefined; configured: boolean };
  requests: Array<[string, number]>;
  db: Awaited<ReturnType<typeof createTestPlatformDb>>["db"];
}) => Promise<void>) {
  const { db } = await createTestPlatformDb();
  const dir = await mkdtemp(join(tmpdir(), "matrix-cli-boundary-"));
  try {
    vi.stubEnv("MATRIX_CLI_DEVICE_SESSIONS", "true");
    vi.stubEnv("NEXT_PUBLIC_MATRIX_APP_URL", config.platformUrl);
    vi.stubEnv("CLERK_SECRET_KEY", "test-only");
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    vi.stubEnv("MATRIX_API_ORIGIN", "https://api.matrix-os.com");
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_device_routes");
    for (const [i, slot] of ["primary", "dev"].entries()) {
      await insertUserMachine(db, {
        machineId: "machine-" + slot, clerkUserId: "user_alice", runtimeSlot: slot,
        handle: i ? "alice-dev" : "alice", status: "running", publicIPv4: "203.0.113." + (10 + i),
        provisionedAt: "2026-10-12T00:00:00.000Z",
      });
    }
    const rollout = { value: true as boolean | undefined, configured: true };
    const app = createApp({
      featureFlags: {
        get configured() { return rollout.configured; },
        evaluate: async key => key === "cli-device-sessions" ? rollout.value : undefined,
        onFlagChange: () => vi.fn(), shutdown: async () => undefined,
      },
      db, orchestrator: stubOrchestrator(),
      clerkAuth: createClerkAuth({
        verifyToken: async token => {
          if (token === "clerk-other") return { sub: "user_bob" };
          if (token !== "clerk-test") throw new Error("Not a test session");
          return { sub: "user_alice" };
        },
      }),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    const requests: Array<[string, number]> = [];
    // Transport stays in-process. Keep both producers and the CLI's on-disk consumer real.
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.origin === "https://api.clerk.com") {
        return Response.json({ id: "user_alice", banned: false, locked: false });
      }
      const headers = new Headers(init?.headers);
      headers.set("host", url.host);
      const res = await app.request(url.pathname + url.search, { ...init, headers });
      requests.push([url.pathname, res.status]);
      return res;
    });
    await run({ app, dir, requests, db, rollout });
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await destroyTestPlatformDb(db);
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}

it("enrolls on a shared Preview with another branch's core schema without replacing its marker", () =>
  scenario(async ({ app, dir, db }) => {
    // Reproduce the deployed generation-42 collision on an isolated pre-session database.
    const previous = await db.transaction(async tx => {
      await sql`DROP TABLE client_session_challenges, client_sessions`.execute(tx.executor);
      await sql`ALTER TABLE device_codes DROP COLUMN client_public_key, DROP COLUMN client_label`.execute(tx.executor);
      await sql`DELETE FROM platform_schema_revisions WHERE scope = 'client-sessions'`.execute(tx.executor);
      return sql`UPDATE platform_schema_revisions SET generation = generation + 1, fingerprint = 'other-preview'
        WHERE scope = 'core' RETURNING generation, fingerprint`.execute(tx.executor);
    });
    const legacy = await requestDeviceCode(config);
    await runPlatformStartupMigrations(db.kysely);
    const auth = await approveLogin(app, dir, true);
    expect(auth.sessionId).toBeTruthy();
    await runPlatformStartupMigrations(db.kysely);
    const core = await sql`SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'core'`.execute(db.executor);
    expect(core.rows).toEqual(previous.rows);
    expect(await db.executor.selectFrom("device_codes").select("client_label")
      .where("device_code", "=", legacy.deviceCode).executeTakeFirst()).toEqual({ client_label: null });
    expect((await verifySyncJwt(auth.accessToken, { secret: JWT_SECRET, db })).sid).toBe(auth.sessionId);
    await sql`UPDATE platform_schema_revisions SET fingerprint = 'conflict' WHERE scope = 'client-sessions'`.execute(db.executor);
    await expect(runPlatformStartupMigrations(db.kysely)).rejects.toThrow("Conflicting platform schema fingerprints");
  }), 30_000);

it("rejects an expired legacy device grant and restores the same computer after a fresh approval", () =>
  scenario(async ({ app, dir, requests }) => {
    const auth = await approveLogin(app, dir);
    const claims = await verifySyncJwt(auth.accessToken, { secret: JWT_SECRET });
    expect(claims.exp - claims.iat).toBe(86400);
    const connect = () => createMcpProfileContext({ configDir: dir, profileName: "cloud" }).resolveRuntime("dev");
    const rt = await connect();
    expect(rt.computer.handle).toBe("alice-dev");
    const selected = await verifySyncJwt(rt.token, { secret: JWT_SECRET });
    expect(selected.exp).toBeLessThanOrEqual(claims.exp);
    expect(selected.verified_human_browser).toBeUndefined();

    vi.setSystemTime(auth.expiresAt - 61_000);
    expect((await connect()).computer.handle).toBe("alice-dev");
    vi.setSystemTime(auth.expiresAt - 60_000);
    await expect(connect()).rejects.toMatchObject({ code: "auth_required" });
    expect(requests.slice(-2)).toEqual([["/api/auth/computers", 200], ["/api/auth/runtime-selection", 401]]);

    vi.setSystemTime(auth.expiresAt);
    const count = requests.length;
    await expect(connect()).rejects.toMatchObject({ code: "auth_required" });
    expect(requests).toHaveLength(count);
    await approveLogin(app, dir);
    expect((await connect()).computer.handle).toBe("alice-dev");
  }), 30_000);

it("recovers the selected computer after a day offline without a second device approval", () =>
  scenario(async ({ app, dir, requests, db }) => {
    const auth = await approveLogin(app, dir, true);
    const path = authFilePathForProfile("cloud", dir);
    expect(auth.sessionId).toBeTruthy();
    expect(auth).not.toHaveProperty("privateKey");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const first = await verifySyncJwt(auth.accessToken, { secret: JWT_SECRET, db });
    expect(first.sid).toBe(auth.sessionId);
    expect(first.exp - first.iat).toBe(3600);
    const connect = () => createMcpProfileContext({ configDir: dir, profileName: "cloud" }).resolveRuntime("dev");
    expect((await connect()).computer.handle).toBe("alice-dev");
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    const transport = globalThis.fetch;
    vi.stubGlobal("fetch", async () => { throw new TypeError("Offline"); });
    await expect(connect()).rejects.toThrow();
    expect(JSON.parse(await readFile(path, "utf8")).sessionId).toBe(auth.sessionId);
    vi.stubGlobal("fetch", transport);
    vi.setSystemTime(Date.now() + 6000);
    const [one, two] = await Promise.all([connect(), connect()]);
    expect(one.computer.handle).toBe("alice-dev");
    expect(two.computer.handle).toBe("alice-dev");
    expect(requests.filter(([p]) => p.endsWith("/renew"))).toHaveLength(1);
    expect(requests.filter(([p]) => p.endsWith("/device/token"))).toHaveLength(1);
    const next = await loadProfileAuth("cloud", dir);
    const parent = await verifySyncJwt(next!.accessToken, { secret: JWT_SECRET, db });
    expect(parent.sid).toBe(first.sid);
    expect(parent.session_provenance).toBe("clerk-device");
    const child = await verifySyncJwt(one.token, { secret: JWT_SECRET, db });
    expect(child.sid).toBe(first.sid);
    expect(child.exp).toBeLessThanOrEqual(parent.exp);
    expect(child.verified_human_browser).toBeUndefined();
    await clearProfileAuth("cloud", dir);
    expect(await loadProfileAuth("cloud", dir)).toBeNull();
    for (const token of [next!.accessToken, one.token]) {
      await expect(verifySyncJwt(token, { secret: JWT_SECRET, db })).rejects.toThrow();
    }
  }), 30_000);

const day = 86_400_000;
const post = (action: string, data: object) => fetch(config.platformUrl + "/api/auth/session/" + action, {
  method: "POST", signal: AbortSignal.timeout(5000),
  headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});

async function proofFor(dir: string, runtimeSlot = "primary", key?: KeyObject) {
  const { sessionId, privateKey } = JSON.parse(await readFile(authFilePathForProfile("cloud", dir), "utf8"));
  const { nonce } = await (await post("challenge", { sessionId })).json();
  const message = JSON.stringify(["matrix-session-renew-v1", config.platformUrl, sessionId, nonce, runtimeSlot]);
  const signature = sign(null, Buffer.from(message), key ?? createPrivateKey({
    key: Buffer.from(privateKey, "base64url"), format: "der", type: "pkcs8",
  })).toString("base64url");
  return { sessionId, runtimeSlot, nonce, signature };
}

it("accepts two independent proofs, consumes each once and binds the key, slot and account", () =>
  scenario(async ({ app, dir }) => {
    const login = await approveLogin(app, dir, true);
    const path = "/api/auth/sessions/" + login.sessionId;
    expect((await app.request(path, {
      method: "DELETE", headers: { authorization: "Bearer clerk-other" },
    })).status).toBe(404);
    const [a, b] = await Promise.all([proofFor(dir), proofFor(dir, "dev")]);
    const replies = await Promise.all([post("renew", a), post("renew", b)]);
    expect(replies.map(r => r.status)).toEqual([200, 200]);
    expect((await replies[1].json()).handle).toBe("alice-dev");
    expect((await post("renew", a)).status).toBe(400);
    const wrong = await proofFor(dir, "primary", generateKeyPairSync("ed25519").privateKey);
    expect((await post("renew", wrong)).status).toBe(401);
    const good = await proofFor(dir);
    expect((await post("renew", { ...good, runtimeSlot: "dev" })).status).toBe(401);
    expect((await post("renew", { sessionId: login.sessionId, accessToken: login.accessToken })).status).toBe(400);
    vi.setSystemTime(Date.now() + 60_000);
    expect((await post("renew", good)).status).toBe(400);
    const late = await proofFor(dir);
    expect((await app.request(path, {
      method: "DELETE", headers: { authorization: "Bearer clerk-test" },
    })).status).toBe(204);
    expect((await post("renew", late)).status).toBe(401);
    vi.setSystemTime(Date.now() + day);
    expect(await loadProfileAuth("cloud", dir)).toBeNull();
  }), 30_000);

it("enforces the original absolute date after repeated renewals and ends an idle second device", () =>
  scenario(async ({ app, dir }) => {
    const start = Date.now();
    const first = await approveLogin(app, dir, true);
    const other = await approveLogin(app, dir + "/second", true);
    expect(other.sessionId).not.toBe(first.sessionId);
    for (const days of [5, 10, 15, 20, 25, 29]) {
      vi.setSystemTime(start + days * day);
      const grant = await loadProfileAuth("cloud", dir);
      expect(grant?.sessionId).toBe(first.sessionId);
      expect(grant?.maxExpiresAt).toBe(start + 30 * day);
      if (days === 10) expect(await loadProfileAuth("cloud", dir + "/second")).toBeNull();
    }
    vi.setSystemTime(start + 30 * day - 180_000);
    const final = await loadProfileAuth("cloud", dir);
    expect(final?.expiresAt).toBe(Math.floor((start + 30 * day) / 1000) * 1000);
    vi.setSystemTime(start + 30 * day);
    expect(await loadProfileAuth("cloud", dir)).toBeNull();
  }), 30_000);

it("shares a cross-day renewal between independent CLI clients on one profile", () =>
  scenario(async ({ app, dir, requests }) => {
    const login = await approveLogin(app, dir, true);
    vi.setSystemTime(Date.now() + day);
    // Separate module instances model the independent in-memory caches of two port forwarders.
    const first = await import("../../packages/sync-client/src/auth/token-store.js");
    vi.resetModules();
    const second = await import("../../packages/sync-client/src/auth/token-store.js");
    expect(first.loadProfileAuth).not.toBe(second.loadProfileAuth);
    const [a, b] = await Promise.all([first, second].map(client =>
      client.loadProfileAuth("cloud", dir, login)));
    expect(a?.sessionId).toBe(login.sessionId);
    expect(a!.expiresAt).toBeGreaterThan(Date.now());
    expect(b?.accessToken === a?.accessToken).toBe(true);
    expect(requests.filter(([p]) => p.endsWith("/renew"))).toHaveLength(1);
  }), 30_000);

it("does not resurrect a profile when logout wins a delayed renewal write", () =>
  scenario(async ({ app, dir }) => {
    await approveLogin(app, dir, true);
    vi.setSystemTime(Date.now() + 57 * 60_000);
    const transport = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const res = await transport(input, init);
      if (input.endsWith("/renew")) await clearProfileAuth("cloud", dir);
      return res;
    });
    expect(await loadProfileAuth("cloud", dir)).toBeNull();
    expect(await loadProfileAuth("cloud", dir)).toBeNull();
  }), 30_000);

it("diagnoses an unavailable account check without logging credentials and can retry", () =>
  scenario(async ({ app, dir }) => {
    const login = await approveLogin(app, dir, true);
    const proof = await proofFor(dir);
    const transport = globalThis.fetch;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const kind of ["TypeError", "AccountStatusUnavailable"]) {
        vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
          if (!input.startsWith("https://api.clerk.com/")) return transport(input, init);
          if (kind === "TypeError") throw new TypeError("private provider diagnostics");
          return new Response("private provider response", { status: 502 });
        });
        const result = await post("renew", proof);
        expect(result.status).toBe(503);
        expect(await result.json()).toEqual({ error: "unavailable" });
        expect(log.mock.calls).toEqual([["[client-sessions] request failed", "/api/auth/session/renew", kind]]);
        log.mockClear();
      }
    } finally {
      vi.stubGlobal("fetch", transport);
      log.mockRestore();
    }
    expect((await post("renew", proof)).status).toBe(200);
    expect((await loadProfileAuth("cloud", dir))?.sessionId).toBe(login.sessionId);
  }), 30_000);

it("logs the route template and no session IDs or storage details when revocation fails", () =>
  scenario(async ({ app, dir, db }) => {
    const login = await approveLogin(app, dir, true);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const update = vi.spyOn(db.executor, "updateTable").mockImplementationOnce(() => {
      throw Object.assign(new Error("private storage details"), { name: "private driver diagnostic" });
    });
    try {
      const revoke = () => app.request("/api/auth/sessions/" + login.sessionId, {
        method: "DELETE", headers: { authorization: "Bearer clerk-test" },
      });
      const result = await revoke();
      expect(result.status).toBe(503);
      expect(await result.json()).toEqual({ error: "unavailable" });
      expect(log.mock.calls).toEqual([["[client-sessions] request failed", "/api/auth/sessions/:id", "Error"]]);
      expect((await revoke()).status).toBe(204);
    } finally {
      update.mockRestore();
      log.mockRestore();
    }
  }), 30_000);

it("recovers after a lost response and refuses a banned account", () =>
  scenario(async ({ app, dir }) => {
    const login = await approveLogin(app, dir, true);
    const transport = globalThis.fetch;
    vi.setSystemTime(Date.now() + day);
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const res = await transport(input, init);
      if (input.endsWith("/renew")) throw new TypeError("Reply lost");
      return res;
    });
    await expect(loadProfileAuth("cloud", dir)).rejects.toMatchObject({ code: "platform_unreachable" });
    vi.stubGlobal("fetch", transport);
    vi.setSystemTime(Date.now() + 5000);
    expect((await loadProfileAuth("cloud", dir))?.sessionId).toBe(login.sessionId);
    vi.setSystemTime(Date.now() + day);
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
      input.startsWith("https://api.clerk.com/") ? Response.json({ id: "user_alice", banned: true, locked: false })
        : transport(input, init));
    expect(await loadProfileAuth("cloud", dir)).toBeNull();
  }), 30_000);

it("preserves the parent limit across WS and editor exchange without delegating approval or device control", () =>
  scenario(async ({ app, dir, db }) => {
    const auth = await approveLogin(app, dir, true);
    const outputs: string[] = [];
    for (const path of ["/api/auth/ws-token", "/vm/alice/api/auth/ws-token"]) {
      const response = await app.request(path, {
        headers: { host: "app.matrix-os.com", authorization: "Bearer " + auth.accessToken },
      });
      expect(response.status).toBe(200);
      outputs.push((await response.json()).token);
    }
    vi.stubGlobal("fetch", async () => new Response("editor"));
    const editor = await app.request("/", {
      headers: { host: "code.matrix-os.com", cookie: "matrix_code_session=" + auth.accessToken },
    });
    const cookie = editor.headers.get("set-cookie")?.match(/matrix_code_session=([^;]+)/)?.[1];
    expect(Boolean(cookie)).toBe(true);
    outputs.push(cookie!);
    for (const token of outputs) {
      const claims = await verifySyncJwt(token, { secret: JWT_SECRET, db });
      expect(claims.sid).toBe(auth.sessionId);
      expect(claims.exp * 1000).toBeLessThanOrEqual(auth.expiresAt);
      expect(claims.session_token_exp).toBe(auth.expiresAt / 1000);
      expect(claims.session_provenance).toBeUndefined();
      expect(claims.verified_human_browser).toBeUndefined();
      expect((await app.request("/api/auth/sessions", {
        headers: { authorization: "Bearer " + token },
      })).status).toBe(401);
      await expect(verifySyncJwt(token, { secret: JWT_SECRET })).rejects.toThrow();
    }
  }), 30_000);

it("evicts the least recently used device and retains only five outstanding proofs", () =>
  scenario(async ({ app, dir, db }) => {
    const first = await approveLogin(app, dir, true);
    for (let i = 1; i <= 20; i++) {
      vi.setSystemTime(Date.now() + 1000);
      await approveLogin(app, dir, true);
    }
    const list = await app.request("/api/auth/sessions", { headers: { authorization: "Bearer clerk-test" } });
    expect((await list.json()).sessions).toHaveLength(20);
    await expect(verifySyncJwt(first.accessToken, { secret: JWT_SECRET, db })).rejects.toThrow();
    const oldest = await proofFor(dir);
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(Date.now() + 1000);
      await proofFor(dir);
    }
    expect((await post("renew", oldest)).status).toBe(400);
  }), 30_000);

it("checks computer access at renewal and clears the local key even if logout is offline", () =>
  scenario(async ({ app, dir, db }) => {
    const auth = await approveLogin(app, dir, true);
    const change = () => db.executor.updateTable("user_machines").where("runtime_slot", "=", "dev");
    const refresh = async () => (await post("renew", await proofFor(dir, "dev"))).status;
    await change().set({ status: "stopped" }).execute();
    expect(await refresh()).toBe(200);
    await change().set({ activation_state: "pending" }).execute();
    expect(await refresh()).toBe(404);
    await change().set({ activation_state: "authorized", clerk_user_id: "user_bob" }).execute();
    expect(await refresh()).toBe(404);
    await change().set({ clerk_user_id: "user_alice", deleted_at: new Date().toISOString() }).execute();
    expect(await refresh()).toBe(404);
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      vi.stubGlobal("fetch", async () => { throw new TypeError("Offline"); });
      await clearProfileAuth("cloud", dir);
      expect(await loadProfileAuth("cloud", dir)).toBeNull();
      expect(warn).toHaveBeenCalledWith("Signed out locally. Remote sign-out could not be confirmed.");
      expect((await verifySyncJwt(auth.accessToken, { secret: JWT_SECRET, db })).sid).toBe(auth.sessionId);
    } finally {
      warn.mockRestore();
    }
  }), 30_000);

it("offers renewable login only with an enabled rollout, and rechecks before enrollment", () =>
  scenario(async ({ app, dir, db, rollout }) => {
    for (const value of [undefined, false, true]) {
      rollout.value = value;
      rollout.configured = value !== true;
      const login = await approveLogin(app, dir, true, false);
      expect(login.sessionId).toBeUndefined();
    }
    rollout.configured = true;
    const login = await approveLogin(app, dir, true, true, () => { rollout.value = false; });
    expect(login.sessionId).toBeUndefined();
    expect(await db.executor.selectFrom("client_sessions").select("id").execute()).toEqual([]);
    rollout.value = true;
    const enrolled = await approveLogin(app, dir, true);
    rollout.value = false;
    vi.setSystemTime(enrolled.expiresAt + 1);
    expect((await loadProfileAuth("cloud", dir))?.sessionId).toBe(enrolled.sessionId);
  }), 30_000);

it("reports session store outages as retryable and keeps invalid credentials at 401", () =>
  scenario(async ({ app, dir, db }) => {
    const login = await approveLogin(app, dir, true);
    const list = (token: string) => app.request("/api/auth/sessions", {
      headers: { authorization: "Bearer " + token },
    });
    expect((await list("invalid")).status).toBe(401);
    expect((await list(login.accessToken)).status).toBe(200);
    const authorization = "Bearer " + login.accessToken;
    const query = vi.spyOn(db.executor, "selectFrom");
    const fail = () => query.mockImplementationOnce(() => { throw new Error("database offline"); });
    try {
      for (const path of ["/api/auth/sessions", "/api/me", "/api/support/identity", "/billing/checkout"]) {
        fail();
        const response = await app.request(path, { method: path.startsWith("/billing") ? "POST" : "GET", headers: { authorization } });
        expect.soft(response.status, path).toBeGreaterThanOrEqual(500);
        expect(await response.text()).not.toContain("database offline");
      }
      fail();
      const verify = createGmailOwnerSessionVerifier(undefined, JWT_SECRET, db);
      await expect.soft(verify({ authorization, handle: login.handle, ownerId: login.userId })).rejects.toThrow("database offline");
      fail();
      const resolve = createJourneyUserResolver({ db, syncJwtSecret: JWT_SECRET });
      const headers = new Headers({ authorization });
      await expect.soft(resolve({ req: { header: headers.get.bind(headers) } } as never)).rejects.toThrow("database offline");
    } finally {
      query.mockRestore();
    }
  }), 30_000);

it("closes both ends of hosted main and forwarded sockets when the approved bearer expires", () =>
  scenario(async ({ app, dir, db }) => {
    const login = await approveLogin(app, dir, true);
    const server = createServer();
    const permitted = { runtimeProxyAllowed: true } as never;
    registerPlatformWebSocketUpgradeHandler({
      server, app: { capturePlatformEvent: vi.fn() }, db,
      env: {}, platformSecret: "platform-secret-test-integration", platformJwtSecret: JWT_SECRET,
      legacyContainerRoutingEnabled: false, codeServerPort: 8080,
      getRuntimeEntitlementDecision: () => permitted, getRuntimeEntitlementDecisionForUser: async () => permitted,
    });
    const sockets: PassThrough[] = [];
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(login.expiresAt - 10_000);
    try {
      for (const path of ["/ws", "/vm/alice/ws/forward"]) {
        const upstream = new PassThrough();
        // Avoid feeding the HTTP upgrade headers back through a duplex pipe.
        vi.spyOn(upstream, "pipe").mockReturnValue(upstream);
        const write = vi.spyOn(upstream, "write");
        const client = new PassThrough();
        sockets.push(upstream, client);
        tls.connect.mockImplementationOnce((_options, connected) => { queueMicrotask(connected); return upstream; });
        const request = { url: path + "?token=" + encodeURIComponent(login.accessToken), method: "GET",
          headers: { host: "app.matrix-os.com", upgrade: "websocket" } };
        await server.listeners("upgrade")[0](request, client, Buffer.alloc(0));
        expect(write).toHaveBeenCalledTimes(1);
        expect(String(write.mock.calls[0][0]).includes(login.accessToken)).toBe(false);
      }
      await vi.advanceTimersByTimeAsync(9_999);
      expect(sockets.map(s => s.destroyed)).toEqual([false, false, false, false]);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.map(s => s.destroyed)).toEqual([true, true, true, true]);
    } finally {
      for (const socket of sockets) socket.destroy();
      vi.useRealTimers();
    }
  }), 30_000);

it("renews on sync commits but requires a daemon restart for a new approval on the same profile", () =>
  scenario(async ({ app, dir }) => {
    const first = await approveLogin(app, dir, true);
    const pin = { profileName: "cloud", source: "profile" as const, auth: first };
    const files = createDaemonAuthFileAccessors(pin, dir);
    const ipc = createIpcHandler({
      config: { platformUrl: config.platformUrl, gatewayUrl: config.platformUrl, profile: "cloud",
        syncPath: dir, peerId: "peer-1", pauseSync: false, gatewayFolder: "" },
      syncState: { manifestVersion: 0, lastSyncAt: 0, files: {}, conflicts: {} },
      logger: { info: vi.fn() }, saveConfig: vi.fn(), persistPauseState: vi.fn(), exit: vi.fn(), ...files,
    });
    const getConfig = () => ipc("getConfig", {});
    const realFetch = globalThis.fetch;
    const sent: boolean[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith("https://gateway.test/")) return realFetch(url, init);
      const current = await loadProfileAuth("cloud", dir);
      sent.push(new Headers(init?.headers).get("authorization") === "Bearer " + current?.accessToken);
      return Response.json({ manifestVersion: 2, committed: 1 });
    });
    const client = { gatewayUrl: "https://gateway.test", token: "old", getToken: async () => {
      const auth = await files.loadAuth();
      if (!auth) throw new Error("signed out");
      return auth.accessToken;
    } };
    await commitFiles(client, [], 1);
    vi.setSystemTime(first.expiresAt + 1000);
    await commitFiles(client, [], 2);
    expect(await getConfig()).not.toHaveProperty("restartRequired");
    await clearProfileAuth("cloud", dir);
    await expect(commitFiles(client, [], 3)).rejects.toThrow();
    await approveLogin(app, dir, true);
    for (const command of ["status", "sync.status"]) {
      const state = await ipc(command, {});
      expect(state).toMatchObject({ service: "running", status: "error", auth: "restart_required", restartRequired: true });
      expect(state).not.toHaveProperty("accessToken");
    }
    expect(await getConfig()).toHaveProperty("restartRequired", true);
    await expect(commitFiles(client, [], 4)).rejects.toThrow();
    expect(sent).toEqual([true, true]);
  }), 30_000);
