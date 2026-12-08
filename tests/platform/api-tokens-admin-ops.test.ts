import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange.js";
import { createApiTokenRepository } from "../../packages/platform/src/api-tokens/repository.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const JWT_SECRET = "j".repeat(40);
let db: PlatformDB;
beforeEach(async () => { db = await setupProxyRoutingTest(); process.env.PLATFORM_JWT_SECRET = JWT_SECRET; });
afterEach(async () => { await cleanupProxyRoutingTest(db); });

function app() {
  return createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123", platformJwtSecret: JWT_SECRET,
    env: { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api", PLATFORM_JWT_SECRET: JWT_SECRET } } as never);
}
async function tokenFor(bundle: "admin" | "read_only", name: string) {
  const created = await createApiTokenRepository(db).create("user_alice", { name, bundle, computers: "all", expiresInDays: 30 }, "test");
  return { id: created.token.id, jwt: (await issueApiAccessJwt({ secret: JWT_SECRET, owner: "user_alice", token: created.token }))!.accessToken };
}
const call = (target: ReturnType<typeof app>, op: string, jwt: string, body: unknown = {}) => target.request(`/api/v1/${op}`, {
  method: "POST", headers: { host: "app.matrix-os.com", authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify(body),
});

// Codex P1: the Admin bundle promised list and revoke, but no token-callable operation existed.
describe("token administration with an Admin token", () => {
  it("lists and revokes tokens, and a Read-only token can do neither", async () => {
    const target = app();
    const admin = await tokenFor("admin", "admin agent");
    const reader = await tokenFor("read_only", "reader");
    const listed = await call(target, "tokens.list", admin.jwt);
    expect(listed.status).toBe(200);
    const body = await listed.json() as { result: { items: { id: string; name: string }[] } };
    expect(body.result.items.map((t) => t.name).sort()).toEqual(["admin agent", "reader"]);
    expect((await call(target, "tokens.list", reader.jwt)).status).toBe(403);
    expect((await call(target, "tokens.revoke", reader.jwt, { tokenId: admin.id })).status).toBe(403);
    const revoked = await call(target, "tokens.revoke", admin.jwt, { tokenId: reader.id });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({ result: { id: reader.id, revoked: true } });
    expect((await call(target, "tokens.list", reader.jwt)).status).toBe(403);
  });

  it("lists and revokes through the SDK with a scoped Admin bearer", async () => {
    const target = app();
    const admin = await tokenFor("admin", "SDK admin");
    const reader = await tokenFor("read_only", "SDK reader");
    const clientFor = (jwt: string) => createMatrixClient({
      platformUrl: "https://app.matrix-os.com",
      auth: { kind: "bearer", token: jwt },
      fetch: (url, init) => target.request(String(url), init),
    });
    const adminClient = clientFor(admin.jwt);
    const readerClient = clientFor(reader.jwt);
    try {
      expect((await adminClient.tokens.list()).map(({ id }) => id)).toEqual(expect.arrayContaining([admin.id, reader.id]));
      await expect(readerClient.tokens.revoke(admin.id)).rejects.toMatchObject({ code: "denied" });
      await expect(adminClient.tokens.revoke(reader.id)).resolves.toBeUndefined();
      expect((await adminClient.tokens.list()).map(({ id }) => id)).not.toContain(reader.id);
    } finally {
      adminClient.dispose();
      readerClient.dispose();
    }
  });

  it("never lets a token create a token", async () => {
    const target = app();
    const admin = await tokenFor("admin", "admin agent");
    expect((await call(target, "tokens.create", admin.jwt, { name: "x", bundle: "admin", computers: "all" })).status).not.toBe(200);
    const rest = await target.request("/api/tokens", { method: "POST", headers: { host: "app.matrix-os.com", authorization: `Bearer ${admin.jwt}`, "content-type": "application/json" }, body: JSON.stringify({ name: "x", bundle: "admin", computers: "all" }) });
    expect(rest.status).toBe(401);
  });
});
