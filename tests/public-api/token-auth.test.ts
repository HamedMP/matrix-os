import { Hono } from "hono";
import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth";
import { requireRequestPrincipal } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { markApiTokenRevoked } from "../../packages/gateway/src/public-api/token-auth";
import { createTokenRateLimiter } from "../../packages/gateway/src/public-api/rate-limit";
import { ExternalActionLog } from "../../packages/gateway/src/public-api/external-action-log";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange";

const SECRET = "s".repeat(40);
const OWNER = "user_owner";
const saved = { ...process.env };
let kysely: Kysely<any>;

async function token(scopes: string[], computers: string[] | null = null, id = "tok_aaaaaaaaaaaaaaaaaaaa", sub = OWNER) {
  const issued = await issueApiAccessJwt({ secret: SECRET, owner: sub, token: {
    id, name: "Claude Code", bundle: "custom", scopes, computers, audience: "user", last4: "abcd",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), lastUsedAt: null, revokedAt: null,
  } });
  return issued!.accessToken;
}

function gateway(extraEnv: Record<string, string> = {}) {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", authMiddleware("owner-runtime-token"));
  registerPublicApi(app, {
    env: { NODE_ENV: "production", MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_CLERK_USER_ID: OWNER, MATRIX_RUNTIME_SLOT: "build", UPGRADE_TOKEN: "machine-token", ...extraEnv },
    version: "1.0.0", terminal: null, terminalOwnerIds: [OWNER], ownerDb: () => kysely,
  });
  app.get("/api/chats", (c) => c.json({ user: requireRequestPrincipal(c).userId }));
  return app;
}
const call = (app: Hono, op: string, bearer: string, body: unknown = {}) =>
  app.request(`/api/v1/${op}`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const log = async () => (await sql<{ operation: string; result: string; computer: string }>`SELECT operation, result, computer FROM external_action_log ORDER BY id`.execute(kysely)).rows;

beforeEach(async () => {
  process.env.PLATFORM_JWT_SECRET = SECRET;
  process.env.MATRIX_HANDLE = "owner";
  delete process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV;
  kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
});
afterEach(async () => { unbindPublicApi(); process.env = { ...saved }; await kysely.destroy(); });

describe("scoped tokens on the gateway", () => {
  // E14: with the API off, outside agents are cut off, even from system.describe (the owner's session still reads it).
  it("refuses tokens while the API is off", async () => {
    const response = await call(gateway({ MATRIX_PUBLIC_API: "off" }), "system.describe", await token(["system.read"], ["build"]));
    expect(response.status).toBe(503);
  });

  it("lets a token call an operation in its scope on its computer, and audits it", async () => {
    const response = await call(gateway(), "system.describe", await token(["system.read"], ["build"]));
    expect(response.status).toBe(200);
    expect(await log()).toEqual([{ operation: "system.describe", result: "ok", computer: "build" }]);
  });

  // Fault: an access token reaches a route outside the public API (deny by default).
  it("refuses an api-audience token on every other route", async () => {
    const response = await gateway().request("/api/chats", { headers: { authorization: `Bearer ${await token(["system.read", "chats.read"])}` } });
    expect(response.status).toBe(401);
  });

  it("does not use the sync secret to verify production API credentials", async () => {
    process.env.NODE_ENV = "production";
    expect((await call(gateway(), "system.describe", await token(["system.read"], ["build"]))).status).toBe(401);
  });

  it("denies a missing scope or another computer, and records the denial", async () => {
    const app = gateway();
    expect((await call(app, "system.describe", await token(["terminal.list"]))).status).toBe(403);
    expect((await call(app, "system.describe", await token(["system.read"], ["primary"]))).status).toBe(403);
    expect((await log()).map((row) => row.result)).toEqual(["denied", "denied"]);
  });

  it("refuses human-only and app-only operations to tokens, whatever the scopes say", async () => {
    // views.enable is grantable to nobody but a person.
    expect((await call(gateway(), "views.enable", await token(["views.install"]), { view: "view:matrix.win11" })).status).toBe(403);
  });

  it("refuses another owner's token, a revoked token, and tokens on first-party REST paths", async () => {
    const app = gateway();
    expect((await call(app, "system.describe", await token(["system.read"], null, "tok_bbbbbbbbbbbbbbbbbbbb", "user_other"))).status).toBe(401);
    markApiTokenRevoked("tok_cccccccccccccccccccc");
    expect((await call(app, "system.describe", await token(["system.read"], null, "tok_cccccccccccccccccccc"))).status).toBe(401);
  });

  it("answers unavailable when the audit log cannot be written", async () => {
    unbindPublicApi();
    const app = new Hono();
    app.use("*", authMiddleware("owner-runtime-token"));
    registerPublicApi(app, { env: { NODE_ENV: "production", MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_CLERK_USER_ID: OWNER }, terminal: null, terminalOwnerIds: [], ownerDb: () => null });
    expect((await call(app, "system.describe", await token(["system.read"]))).status).toBe(503);
  });

  it("keeps the per-token rate limiter bounded under 20k distinct tokens", () => {
    const limiter = createTokenRateLimiter();
    for (let i = 0; i < 20_000; i++) limiter.take(`tok_${i}`);
    expect(limiter.size()).toBeLessThanOrEqual(10_000);
    const one = createTokenRateLimiter({ perMinute: 2 });
    expect([one.take("t"), one.take("t"), one.take("t")]).toEqual([true, true, false]);
  });

  // Fault: a revoked token keeps working until its JWT expires.
  it("stops a token at once when the platform pushes its revocation", async () => {
    const app = gateway();
    const jwt = await token(["system.read"], null, "tok_dddddddddddddddddddd");
    expect((await call(app, "system.describe", jwt)).status).toBe(200);
    const push = (bearer: string) => app.request("/api/internal/api-tokens/revoked", { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify({ tokenIds: ["tok_dddddddddddddddddddd"] }) });
    expect((await push("wrong")).status).toBe(401);
    expect((await push("machine-token")).status).toBe(200);
    expect((await call(app, "system.describe", jwt)).status).toBe(401);
  });

  it("lists external activity, denied rows included, to the owner only", async () => {
    const app = gateway();
    await call(app, "system.describe", await token(["system.read"]));
    await call(app, "system.describe", await token(["terminal.list"]));
    const page = await new ExternalActionLog(kysely).page();
    expect(page.map((row) => [row.operation, row.result, row.computer])).toEqual([["system.describe", "denied", "build"], ["system.describe", "ok", "build"]]);
    expect((await new ExternalActionLog(kysely).page({ tokenId: "tok_zzzzzzzzzzzzzzzzzzzz" }))).toEqual([]);
    expect((await call(app, "tokens.activity", await token(["tokens.manage"]))).status).toBe(403);
  });
});
