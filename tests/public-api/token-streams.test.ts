import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appOsScopeSatisfied } from "@matrix-os/contracts/app-os";
import { createMatrixClient } from "@matrix-os/client";
import { ExternalActionLog } from "../../packages/gateway/src/public-api/external-action-log";
import { TOKEN_CALLS_PER_MINUTE } from "../../packages/gateway/src/public-api/rate-limit";
import { createStreamReplayLog } from "@matrix-os/contracts/public-api";
import { authMiddleware } from "../../packages/gateway/src/auth";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { registerStreamSource } from "../../packages/gateway/src/public-api/streams";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange";

const SECRET = "s".repeat(40);
const saved = { ...process.env };
let server: ServerType | null = null;
let kysely: Kysely<any> | null = null;
afterEach(async () => {
  unbindPublicApi();
  process.env = { ...saved };
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
  await kysely?.destroy();
});

async function token(id: string, scopes: string[]) {
  return (await issueApiAccessJwt({ secret: SECRET, owner: "user_owner", token: {
    id, name: "t", bundle: "custom", scopes, computers: null, audience: "user", last4: "abcd",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1e9).toISOString(), lastUsedAt: null, revokedAt: null,
  } })).accessToken;
}

describe("token streams and admission edge cases", () => {
  it("disables proxy buffering for an admitted owner-session stream", async () => {
    process.env.PLATFORM_JWT_SECRET = SECRET;
    process.env.MATRIX_HANDLE = "owner";
    const session = await issueSyncJwt({
      secret: SECRET, clerkUserId: "user_owner", handle: "owner", gatewayUrl: "https://owner.matrix-os.com",
      sessionProvenance: "clerk-browser", verifiedHumanBrowser: true,
    });
    const app = new Hono();
    app.use("*", authMiddleware("runtime"));
    const api = registerPublicApi(app, {
      env: { NODE_ENV: "production", MATRIX_CLERK_USER_ID: "user_owner", MATRIX_FLAGS: "studio_v2,studio_v2_api" },
      terminal: null, terminalOwnerIds: [],
    });
    const log = createStreamReplayLog({ epoch: "e1" });
    registerStreamSource("terminal.events", { log: () => log, subscribe: () => () => undefined });
    try {
      const response = await app.request("/api/v1/stream/terminal.events", {
        headers: { authorization: `Bearer ${session.token}` },
      });
      try {
        expect(response.status).toBe(200);
        expect(response.headers.get("x-accel-buffering")).toBe("no");
        expect(response.headers.get("cache-control")).toBe("no-cache");
      } finally {
        await response.body?.cancel();
      }
    } finally {
      await api.close();
    }
  });

  // Fault (review #1): a revoked token's open stream kept delivering events.
  it("closes a token's open stream when the platform pushes its revocation", async () => {
    process.env.PLATFORM_JWT_SECRET = SECRET;
    kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
    unbindPublicApi();
    const app = new Hono();
    app.use("*", authMiddleware("runtime"));
    registerPublicApi(app, { env: { NODE_ENV: "production", MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_CLERK_USER_ID: "user_owner", UPGRADE_TOKEN: "machine" },
      terminal: null, terminalOwnerIds: [], ownerDb: () => kysely });
    const log = createStreamReplayLog<{ n: number }>({ epoch: "e1" });
    const listeners = new Set<(frame: ReturnType<typeof log.append>) => void>();
    registerStreamSource("terminal.events", { log: () => log as never, subscribe: (_p, l) => { listeners.add(l as never); return () => listeners.delete(l as never); } });
    const url: string = await new Promise((resolve) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => resolve(`http://127.0.0.1:${info.port}`)); });
    const jwt = await token("tok_eeeeeeeeeeeeeeeeeeee", ["terminal.list"]);
    const response = await fetch(`${url}/api/v1/stream/terminal.events`, { headers: { authorization: `Bearer ${jwt}` } });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    const push = await fetch(`${url}/api/internal/api-tokens/revoked`, { method: "POST", headers: { authorization: "Bearer machine", "content-type": "application/json" }, body: JSON.stringify({ tokenIds: ["tok_eeeeeeeeeeeeeeeeeeee"] }) });
    expect(push.status).toBe(200);
    await vi.waitFor(() => expect(listeners.size).toBe(0));
    const reader = response.body!.getReader();
    for (;;) { const { done } = await reader.read(); if (done) break; }
  });

  it("audits token stream opens and scope denials using the REST token budget", async () => {
    process.env.PLATFORM_JWT_SECRET = SECRET;
    kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
    const app = new Hono();
    app.use("*", authMiddleware("runtime"));
    const api = registerPublicApi(app, {
      env: { NODE_ENV: "production", MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_CLERK_USER_ID: "user_owner" },
      terminal: null, terminalOwnerIds: [], ownerDb: () => kysely,
    });
    const replay = createStreamReplayLog({ epoch: "e1" });
    registerStreamSource("terminal.events", { log: () => replay, subscribe: () => () => undefined });
    const tokenId = "tok_ffffffffffffffffffff";
    const allowed = await token(tokenId, ["terminal.list"]);
    const denied = await token(tokenId, ["system.read"]);
    const open = (jwt: string) => app.request("/api/v1/stream/terminal.events", { headers: { authorization: `Bearer ${jwt}` } });
    const actions = new ExternalActionLog(kysely);

    try {
      const response = await open(allowed);
      expect(response.status).toBe(200);
      await response.body!.cancel();
      expect((await open(denied)).status).toBe(403);
      expect(await api.auditLog()).toBeInstanceOf(ExternalActionLog);
      expect(await actions.page({ tokenId })).toMatchObject([
        { operation: "terminal.events", result: "denied", errorCode: "denied", computer: "primary" },
        { operation: "terminal.events", result: "ok", errorCode: null, computer: "primary" },
      ]);

      for (let i = 2; i < TOKEN_CALLS_PER_MINUTE; i++) expect((await open(denied)).status).toBe(403);
      const full = await open(denied);
      expect(full.status).toBe(429);
      expect(full.headers.get("retry-after")).toBeTruthy();
      const rest = await app.request("/api/v1/system.describe", {
        method: "POST", headers: { authorization: `Bearer ${denied}`, "content-type": "application/json" }, body: "{}",
      });
      expect(rest.status).toBe(429);
      expect((await actions.page({ tokenId }))[0]?.id).toBe(String(TOKEN_CALLS_PER_MINUTE));
    } finally {
      await api.close();
    }
  });

  // Fault (review #5): a scope from a newer platform crashed admission with a TypeError.
  it("treats a scope this build does not know as granting nothing", () => {
    expect(appOsScopeSatisfied(["future.scope" as never], "terminal.list")).toBe(false);
  });

  // Fault (review gap): the SSE client retried a refused stream forever.
  it("stops and reports when a stream is refused for good", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 404 }));
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch: fetchMock as never });
    const onError = vi.fn();
    client.subscribe("terminal.events", { onEvent: () => undefined, resync: async () => undefined, onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("not_found"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
