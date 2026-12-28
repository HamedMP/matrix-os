import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtemp, rm, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { verifySyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { requestDeviceCode, pollForToken } from "../../packages/sync-client/src/auth/oauth.js";
import { authFilePathForProfile, loadProfileAuth, clearProfileAuth } from "../../packages/sync-client/src/auth/token-store.js";
import { createMcpProfileContext } from "../../packages/sync-client/src/mcp/profile-context.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";
import { JWT_SECRET, stubOrchestrator } from "./proxy-routing-test-utils.js";

const config = { platformUrl: "https://app.matrix-os.com", clientId: "matrixos-cli" };

async function approveLogin(app: ReturnType<typeof createApp>, dir: string, renewable = false) {
  const key = renewable ? generateKeyPairSync("ed25519") : undefined;
  const code = await requestDeviceCode(config, key?.publicKey.export({ format: "jwk" }).x);
  const page = await app.request("/auth/device?user_code=" + code.userCode);
  expect((await page.text()).includes("30 days")).toBe(renewable);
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
  return pollForToken(config, code.deviceCode, 0, code.expiresIn, authFilePathForProfile("cloud", dir), key?.privateKey);
}

async function scenario(run: (ctx: {
  app: ReturnType<typeof createApp>;
  dir: string;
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
    const app = createApp({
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
    await run({ app, dir, requests, db });
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await destroyTestPlatformDb(db);
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}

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
    const path = authFilePathForProfile("cloud", dir);
    const first = await import("../../packages/sync-client/src/auth/device-session.js");
    vi.resetModules();
    const second = await import("../../packages/sync-client/src/auth/device-session.js");
    expect(first.getFreshAuth).not.toBe(second.getFreshAuth);
    const [a, b] = await Promise.all([first, second].map(client =>
      client.getFreshAuth(path, "cloud", dir, login)));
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
    await db.executor.updateTable("user_machines").where("runtime_slot", "=", "dev")
      .set({ deleted_at: new Date().toISOString() }).execute();
    expect((await post("renew", await proofFor(dir, "dev"))).status).toBe(404);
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
