import { sql } from "kysely";
import { decodeJwt } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { isWellFormedTokenSecret } from "../../packages/platform/src/api-tokens/secret.js";
import { startApiTokenRevocationWorker } from "../../packages/platform/src/api-tokens/revocation-queue.js";
import { stubOrchestrator } from "./proxy-routing-test-utils.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";

const JWT_SECRET = "x".repeat(40);
let db: PlatformDB;
function app(user = "user_alice", flags = "studio_v2,studio_v2_api") {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123",
    clerkAuth: createClerkAuth({ verifyToken: vi.fn(async (token: string) => token === "clerk-session" ? { sub: user } : null) }),
    env: { ...process.env, MATRIX_FLAGS: flags, PLATFORM_JWT_SECRET: JWT_SECRET },
  });
}
const headers = { host: "app.matrix-os.com", authorization: "Bearer clerk-session", "content-type": "application/json" };
const create = (target: ReturnType<typeof app>, body: unknown = { name: "Claude Code on This Mac", bundle: "read_only", computers: ["primary"] }) =>
  target.request("/api/tokens", { method: "POST", headers, body: JSON.stringify(body) });

// One SQL session per transaction, like independent Postgres connections racing on the advisory lock.
beforeEach(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); process.env.PLATFORM_JWT_SECRET = JWT_SECRET; });
afterEach(async () => { await destroyTestPlatformDb(db); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("access tokens", () => {
  it("answers the committed revoke independently of gateway delivery", async () => {
    await insertUserMachine(db, {
      machineId: "alice-machine", clerkUserId: "user_alice", handle: "alice", runtimeSlot: "primary", status: "running",
      hetznerServerId: 7, publicIPv4: "203.0.113.1", imageVersion: "stable", serverType: "cpx22",
      provisionedAt: "2026-12-01T00:00:00Z",
    });
    const target = app();
    const { token } = await (await create(target)).json() as { token: { id: string } };
    const started = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn(() => {
      started.resolve("waiting for gateway");
      return finish.promise;
    }));
    const revoke = target.request(`/api/tokens/${token.id}`, { method: "DELETE", headers });
    try {
      const first = await Promise.race([revoke, started.promise]);
      expect(first).toBeInstanceOf(Response);
      expect((first as Response).status).toBe(200);
      const stored = await sql<{ state: string }>`SELECT state FROM api_token_revocation_jobs WHERE token_id = ${token.id}`.execute(db.executor);
      expect(stored.rows).toEqual([{ state: "pending" }]);
    } finally {
      finish.resolve(new Response(null, { status: 204 }));
      await revoke;
    }
  });

  it("retries an undelivered revocation after the platform worker restarts", async () => {
    const target = app();
    const { token } = await (await create(target)).json() as { token: { id: string } };
    expect((await target.request(`/api/tokens/${token.id}`, { method: "DELETE", headers })).status).toBe(200);
    const offline = vi.fn(async () => ({ pushed: 0, missed: 1 }));
    const log = vi.fn();
    await startApiTokenRevocationWorker({ db, push: offline, log })();
    const job = async () => (await sql<{ state: string; attempts: number; missed_count: number }>`
      SELECT state, attempts, missed_count FROM api_token_revocation_jobs WHERE token_id = ${token.id}
    `.execute(db.executor)).rows[0];
    expect(offline).toHaveBeenCalledOnce();
    expect(await job()).toMatchObject({ state: "pending", attempts: 1, missed_count: 1 });
    await sql`UPDATE api_token_revocation_jobs SET next_attempt_at = now() WHERE token_id = ${token.id}`.execute(db.executor);
    const online = vi.fn(async () => ({ pushed: 1, missed: 0 }));
    await startApiTokenRevocationWorker({ db, push: online, log })();
    expect(online).toHaveBeenCalledExactlyOnceWith("user_alice", token.id);
    expect(await job()).toMatchObject({ state: "delivered", attempts: 2, missed_count: 0 });
  });

  it("creates a token, shows its secret once and stores only a hash", async () => {
    const response = await create(app());
    expect(response.status).toBe(201);
    const { token, secret } = await response.json() as { token: Record<string, unknown>; secret: string };
    expect(isWellFormedTokenSecret(secret)).toBe(true);
    expect(token).toMatchObject({ name: "Claude Code on This Mac", bundle: "read_only", computers: ["primary"], last4: secret.slice(-4), revokedAt: null });
    const days = (Date.parse(token.expiresAt as string) - Date.parse(token.createdAt as string)) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    const stored = await sql<{ secret_hash: Buffer }>`SELECT secret_hash FROM api_tokens`.execute(db.executor);
    expect(stored.rows[0]!.secret_hash.toString("utf8")).not.toContain(secret.slice(9, 20));
    const list = await (await app().request("/api/tokens", { headers })).json() as { items: { id: string }[] };
    expect(list.items).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(secret);
  });

  // Fault: a token creates or widens a token, or an approve scope reaches a token.
  it("needs an owner session, refuses approve scopes and validates the request", async () => {
    const { secret } = await (await create(app())).json() as { secret: string };
    const withToken = await app().request("/api/tokens", { method: "POST", headers: { ...headers, authorization: `Bearer ${secret}` }, body: "{}" });
    expect(withToken.status).toBe(401);
    expect((await create(app(), { name: "x", bundle: "custom", scopes: ["chats.approve", "terminal.list"], computers: "all" })).status).toBe(201);
    const scopes = await sql<{ scopes: string[] }>`SELECT scopes FROM api_tokens WHERE bundle = 'custom'`.execute(db.executor);
    expect(scopes.rows[0]!.scopes).toEqual(["terminal.list"]);
    for (const bad of [{ name: "", bundle: "read_only", computers: ["primary"] }, { name: "x", bundle: "read_only", computers: [] }, { name: "x", bundle: "read_only", computers: "all", expiresInDays: 366 }]) {
      expect((await create(app(), bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await create(app("user_alice", ""))).status).toBe(503);
  });

  it("caps new tokens at 20 a day even when they race", async () => {
    const results = await Promise.all(Array.from({ length: 22 }, () => create(app())));
    expect(results.filter((r) => r.status === 201)).toHaveLength(20);
    expect(results.filter((r) => r.status === 429)).toHaveLength(2);
  });

  it("exchanges a secret for a 5-minute api-audience JWT, and refuses revoked or unknown ones", async () => {
    const { token, secret } = await (await create(app())).json() as { token: { id: string }; secret: string };
    const exchange = (value: string) => app().request("/api/tokens/exchange", { method: "POST", headers: { host: "app.matrix-os.com", "content-type": "application/json" }, body: JSON.stringify({ token: value }) });
    const ok = await exchange(secret);
    expect(ok.status).toBe(200);
    const issued = await ok.json() as { accessToken: string; expiresAt: number };
    const claims = decodeJwt(issued.accessToken);
    expect(claims).toMatchObject({ aud: "matrix-os-api", sub: "user_alice", tid: token.id, scp: expect.arrayContaining(["computers.read"]), cmp: ["primary"] });
    expect(claims.exp! - claims.iat!).toBe(300);
    const revokes = await Promise.all([1, 2].map(() => app().request(`/api/tokens/${token.id}`, { method: "DELETE", headers })));
    expect(revokes.map((r) => r.status)).toEqual([200, 200]);
    const events = await sql<{ n: string }>`SELECT count(*) AS n FROM api_token_events WHERE kind = 'revoked'`.execute(db.executor);
    expect(Number(events.rows[0]!.n)).toBe(1);
    expect((await exchange(secret)).status).toBe(401);
    expect((await exchange(`${secret.slice(0, -1)}0`)).status).toBe(401);
  });

  it("keeps owners apart", async () => {
    const { token } = await (await create(app())).json() as { token: { id: string } };
    expect((await app("user_bob").request(`/api/tokens/${token.id}`, { method: "DELETE", headers })).status).toBe(404);
    expect(((await (await app("user_bob").request("/api/tokens", { headers })).json()) as { items: unknown[] }).items).toEqual([]);
  });
});
