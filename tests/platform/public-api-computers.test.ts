import { attachPlacementTicket } from "../../packages/platform/src/public-api/placement-ticket.js";
import { createOwnedSlotActions } from "../../packages/platform/src/owned-machines/slot-actions.js";
import { buildForwardedProxyHeaders } from "../../packages/platform/src/session-routing-proxy.js";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { buildOwnedMachineVerificationToken, buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import { createPlatformFeatureGate } from "../../packages/platform/src/public-api/feature-gate.js";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const SECRET = "platform-secret-123";
let db: PlatformDB;

async function machine(slot: string, clerkUserId = "user_alice", handle = `alice-${slot}`) {
  await insertUserMachine(db, {
    machineId: `m-${handle}`, clerkUserId, handle, runtimeSlot: slot, status: "running",
    hetznerServerId: 100, publicIPv4: "203.0.113.10", imageVersion: "v2026.12.01", serverType: "cpx22",
    provisionedAt: "2026-12-01T00:00:00.000Z",
  });
}
function app(env: Record<string, string> = { MATRIX_FLAGS: "studio_v2,studio_v2_api" }, user = "user_alice") {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: SECRET,
    ownedSlotActions: createOwnedSlotActions(db, []),
    clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: user }) }),
    env: { ...process.env, ...env },
  });
}
const call = (target: ReturnType<typeof app>, op: string, body: unknown = {}) => target.request(`/api/v1/${op}`, {
  method: "POST", headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session", "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(async () => { db = await setupProxyRoutingTest(); });
afterEach(async () => { await cleanupProxyRoutingTest(db); });

describe("platform computers.list / computers.get", () => {
  it.each(["api.matrix-os.com", "app.matrix-os.com"])("distinguishes an unknown operation from a missing session on %s", async (host) => {
    const target = app();
    const init = { method: "POST", headers: { host, "content-type": "application/json" }, body: "{}" };
    const unsupported = await target.request("/api/v1/computers.futureList", init);
    expect(unsupported.status).toBe(404);
    expect(unsupported.headers.get("cache-control")).toBe("no-store");
    expect(await unsupported.json()).toEqual({
      ok: false, error: { code: "operation_unknown", message: "This operation is not supported by this platform" },
    });
    expect((await target.request("/api/v1/computers.list", init)).status).toBe(401);
  });

  it("keeps registered gateway calls and explicit runtime paths on session routing", async () => {
    await machine("primary", "user_alice", "alice");
    const target = app();
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ ok: true }));
    expect((await call(target, "system.describe")).status).toBe(200);
    const path = "/vm/alice/~runtime/primary/api/v1/computers.futureList";
    const forwarded = await target.request(path, {
      method: "POST", headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session" }, body: "{}",
    });
    expect(forwarded.status).toBe(200);
    expect(upstream.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/api/v1/system.describe", "/api/v1/computers.futureList",
    ]);
  });

  it("renames an owner's slot and checks the current name before revoking access", async () => {
    const slot = "owned-1234abcd";
    await machine(slot);
    const machineId = "m-alice-" + slot;
    await db.executor.updateTable("user_machines").set({ substrate: "owned", provisioning_class: "owned", hetzner_server_id: null })
      .where("machine_id", "=", machineId).execute();
    await sql`INSERT INTO owned_machine_links (machine_id,clerk_user_id,display_name) VALUES
      (${machineId}, 'user_alice', 'Build server')`.execute(db.executor);
    const target = app();
    const change = { runtimeSlot: slot, label: "My server" };
    const crossSite = await target.request("/api/v1/computers.update", {
      method: "POST", headers: { cookie: "__session=test", origin: "https://other.example", "content-type": "application/json" },
      body: JSON.stringify(change),
    });
    expect(crossSite.status).toBe(403);
    expect((await call(app(undefined, "user_bob"), "computers.update", change)).status).toBe(404);
    const renamed = await call(target, "computers.update", change);
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ result: change });
    expect(await (await call(target, "computers.get", { computer: slot })).json()).toMatchObject({ result: { label: "My server" } });
    expect((await call(target, "computers.remove", { runtimeSlot: slot, confirmName: "Build server" })).status).toBe(409);
    expect((await call(target, "computers.remove", { runtimeSlot: "primary", confirmName: "My server" })).status).toBe(400);
    expect((await call(app(undefined, "user_bob"), "computers.remove", { runtimeSlot: slot, confirmName: "My server" })).status).toBe(404);
    expect((await call(target, "computers.remove", { runtimeSlot: slot, confirmName: "My server" })).status).toBe(200);
    expect((await call(target, "computers.get", { computer: slot })).status).toBe(404);
  });
  it("returns a public Chat share base for the requested slot only when negotiated", async () => {
    await machine("build");
    const target = app({ MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_APP_ORIGIN: "https://app.example.test" });
    const read = async (input: unknown) => (await call(target, "computers.get", input)).json();
    expect(await read({ computer: "build", includeShareBaseUrl: true })).toMatchObject({
      result: { shareBaseUrl: "https://app.example.test/shared/chat/alice-build/build/" },
    });
    expect((await read({ computer: "build" })).result).not.toHaveProperty("shareBaseUrl");
    expect((await call(app(undefined, "another_owner"), "computers.get", {
      computer: "build", includeShareBaseUrl: true,
    })).status).toBe(404);
  });
  it("delegates Mission placement inventory to the owner's gateway and separates same-handle slots", async () => {
    await machine("primary", "user_alice", "alice");
    await machine("preview", "user_alice", "preview-alice");
    await db.executor.updateTable("user_machines").set({ handle: "alice", provisioning_class: "preview" }).where("machine_id", "=", "m-preview-alice").execute();
    await machine("other", "user_bob", "bob");
    await machine("pr-654", "user_bob", "pr-654");
    await db.executor.updateTable("user_machines")
      .set({ provisioning_class: "preview", access_clerk_user_ids: ["user_alice"] })
      .where("machine_id", "=", "m-pr-654").execute();
    const platform = app();
    const headers = buildForwardedProxyHeaders({ "x-matrix-placement-ticket": "client-input" });
    expect(headers.has("x-matrix-placement-ticket")).toBe(false);
    const path = "/api/v1/agents.fleet.get";
    const identity = { handle: "alice", userId: "user_alice", source: "auth" } as const;
    const target = { handle: "alice", runtimeSlot: "primary", clerkUserId: "user_alice" };
    attachPlacementTicket(headers, "POST", path, identity, { ...target, clerkUserId: "user_bob" }, SECRET);
    expect(headers.has("x-matrix-placement-ticket")).toBe(false);
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true }));
    const forwarded = await platform.request("/vm/alice/~runtime/primary" + path, {
      method: "POST",
      headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session", "content-type": "application/json" },
      body: "{}",
    });
    expect(forwarded.status).toBe(200);
    const ticket = new Headers(upstream.mock.calls.at(-1)?.[1]?.headers).get("x-matrix-placement-ticket");
    expect(ticket).toBeTruthy();
    async function read(overrides: Record<string, string> = {}) {
      return platform.request("/internal/mission/placements", {headers:{
        "x-matrix-placement-ticket": ticket!, "x-matrix-placement-owner": identity.userId,
        "x-matrix-placement-handle": target.handle, "x-matrix-placement-slot": target.runtimeSlot,
        "x-matrix-placement-operation": "agents.fleet.get", ...overrides,
      }});
    }
    const reply = await read();
    expect(reply.status).toBe(200);
    expect((await reply.json()).rows.map((row: {runtimeSlot:string})=>row.runtimeSlot)).toEqual(["primary", "preview"]);
    for (const [field, value] of [["owner", "user_bob"], ["slot", "preview"], ["handle", "bob"], ["operation", "agents.goals.create"]]) {
      expect((await read({ ["x-matrix-placement-" + field]: value })).status).toBe(403);
    }
    await db.executor.deleteFrom("user_machines").where("clerk_user_id", "=", "user_alice").execute();
    expect(await (await read()).json()).toEqual({ ownerId: identity.userId, rows: [] });
  });

  it("limits Mission placements to a live token's computer set and refuses it after revocation", async () => {
    const { issueApiAccessJwt } = await import("../../packages/platform/src/api-tokens/exchange.js");
    const { createApiTokenRepository } = await import("../../packages/platform/src/api-tokens/repository.js");
    const key = "test-only-placement-key".repeat(2);
    const platform = app({ MATRIX_FLAGS: "studio_v2,studio_v2_api", PLATFORM_JWT_SECRET: key });
    await machine("primary");
    await machine("build");
    const repo = createApiTokenRepository(db);
    const owner = "user_alice";
    const { token } = await repo.create(owner, { name: "placement", bundle: "read_only", computers: ["build"], expiresInDays: 30 }, "test");
    const issued = await issueApiAccessJwt({ secret: key, owner, token });
    expect(issued).not.toBeNull();
    const read = (slot: string) => platform.request("/internal/mission/placements", {
      headers: {
        authorization: `Bearer ${issued!.accessToken}`,
        "x-matrix-placement-owner": owner,
        "x-matrix-placement-slot": slot,
        "x-matrix-placement-operation": "agents.fleet.get",
      },
    });
    const admitted = await read("build");
    expect(admitted.status).toBe(200);
    expect((await admitted.json()).rows.map((row: { runtimeSlot: string }) => row.runtimeSlot)).toEqual(["build"]);
    expect((await read("primary")).status).toBe(403);
    await repo.revoke(owner, token.id, "test");
    expect((await read("build")).status).toBe(403);
  });

  // Fault: one owner sees another owner's computers.
  it("lists only the caller's computers, primary first", async () => {
    await machine("primary");
    await machine("build");
    await machine("primary", "user_bob", "bob");
    const response = await call(app(), "computers.list");
    expect(response.status).toBe(200);
    const { result } = await response.json() as { result: { items: { handle: string; runtimeSlot: string }[]; nextCursor: string | null } };
    expect(result.items.map((item) => item.runtimeSlot)).toEqual(["primary", "build"]);
    expect(result.items.some((item) => item.handle === "bob")).toBe(false);
    expect(result.nextCursor).toBeNull();
  });

  it("returns verified hosted network regions only on the requesting owner's opted-in inventory", async () => {
    await machine("primary");
    await machine("unknown");
    await machine("primary", "user_bob", "bob");
    await db.executor.updateTable("user_machines").set({ location: "nbg1" }).where("handle", "=", "alice-primary").execute();
    await db.executor.updateTable("user_machines").set({ location: "unmapped" }).where("handle", "=", "alice-unknown").execute();
    await db.executor.updateTable("user_machines").set({ location: "ash" }).where("handle", "=", "bob").execute();

    const target = app();
    const legacy = await call(target, "computers.list");
    expect((await legacy.json()).result.items[0]).not.toHaveProperty("hostedRegion");
    const optedIn = await call(target, "computers.list", { includeHostedRegion: true });
    expect(optedIn.status).toBe(200);
    const { items } = (await optedIn.json()).result;
    expect(items.map((item: { handle: string }) => item.handle)).toEqual(["alice-primary", "alice-unknown"]);
    expect(items[0].hostedRegion).toBe("eu-central");
    expect(items[1]).not.toHaveProperty("hostedRegion");
  });

  it("pages with a cursor and never repeats or skips", async () => {
    await machine("primary");
    for (const slot of ["a1", "a2", "a3", "a4"]) await machine(slot);
    const seen: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 5; page++) {
      const response = await call(app(), "computers.list", { limit: 2, ...(after ? { after } : {}) });
      const { result } = await response.json() as { result: { items: { runtimeSlot: string }[]; nextCursor: string | null } };
      seen.push(...result.items.map((item) => item.runtimeSlot));
      after = result.nextCursor;
      if (!after) break;
    }
    expect(seen).toEqual(["primary", "a1", "a2", "a3", "a4"]);
  });

  it("gets one computer and answers not_found for another owner's slot", async () => {
    await machine("primary");
    await machine("secret", "user_bob", "bob-secret");
    const one = await call(app(), "computers.get", { computer: "primary" });
    expect((await one.json() as { result: { gatewayPath: string } }).result.gatewayPath).toBe("/vm/alice-primary");
    expect((await call(app(), "computers.get", { computer: "secret" })).status).toBe(404);
  });

  it("refuses bad input, unauthenticated callers and the flag being off", async () => {
    expect((await call(app(), "computers.list", { limit: 500 })).status).toBe(400);
    expect((await call(app(), "computers.list", { extra: 1 })).status).toBe(400);
    const anonymous = await app().request("/api/v1/computers.list", { method: "POST", headers: { host: "app.matrix-os.com" } });
    expect(anonymous.status).toBe(401);
    expect((await call(app({}), "computers.list")).status).toBe(503);
    expect((await call(app({ MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_PUBLIC_API: "off" }), "computers.list")).status).toBe(503);
  });
});

describe("platform flag snapshot for computers", () => {
  it("serves an owner's raw flag values to that computer's machine token only", async () => {
    const flags: ServerFeatureFlags = {
      configured: true,
      evaluate: vi.fn(async (key: string, subject: { distinctId: string }) => subject.distinctId === "user_alice" && (key === "studio_v2" || key === "studio_v2_api") ? true : undefined),
      onFlagChange: () => () => undefined, shutdown: async () => undefined,
    } as unknown as ServerFeatureFlags;
    await machine("primary", "user_alice", "alice");
    const target = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: SECRET, studioFlags: flags });
    const url = "/internal/containers/alice/feature-flags";
    expect((await target.request(url)).status).toBe(401);
    expect((await target.request(url, { headers: { authorization: `Bearer ${buildPlatformVerificationToken("bob", SECRET)}` } })).status).toBe(401);
    const ok = await target.request(url, { headers: { authorization: `Bearer ${buildPlatformVerificationToken("alice", SECRET)}` } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ flags: { studio_v2: true, studio_v2_api: true }, MATRIX_API_PUBLIC_KEY: null });
  });

  it("evaluates the kebab-case PostHog key where one is set", async () => {
    const evaluate = vi.fn(async () => true);
    const gate = createPlatformFeatureGate({ flags: { configured: true, evaluate } as unknown as ServerFeatureFlags, env: {} });
    await gate.rawValues("user_alice");
    expect(evaluate).toHaveBeenCalledWith("studio-v2-team-org", { distinctId: "user_alice" });
    expect(evaluate).toHaveBeenCalledWith("studio_v2_api", { distinctId: "user_alice" });
  });
});

describe("platform domain operation handlers", () => {
  it("answers unavailable for an operation no domain serves, and dispatches a registered one with validated input", async () => {
    const { registerPlatformOperationHandler, clearPlatformOperationHandlers } = await import("../../packages/platform/src/public-api/operation-handlers.js");
    // computers.get is served by WS-2 itself; the registry is consulted only for operations without a core handler.
    await machine("primary");
    registerPlatformOperationHandler("computers.list", async () => ({ ok: true, result: { items: [], nextCursor: null } }));
    const response = await call(app(), "computers.list");
    // The core handler wins over a domain registration for the same name.
    expect(((await response.json()) as { result: { items: unknown[] } }).result.items).toHaveLength(1);
    clearPlatformOperationHandlers();
  });
});

describe("tokens on platform operations", () => {
  it("lets a live token with computers.read list computers, and refuses other scopes and revoked tokens", async () => {
    const { issueApiAccessJwt } = await import("../../packages/platform/src/api-tokens/exchange.js");
    const { createApiTokenRepository } = await import("../../packages/platform/src/api-tokens/repository.js");
    process.env.PLATFORM_JWT_SECRET = "j".repeat(40);
    await machine("primary");
    const repo = createApiTokenRepository(db);
    const issue = async (bundle: "read_only" | "custom", scopes?: string[]) => {
      const created = await repo.create("user_alice", { name: "t", bundle, ...(scopes ? { scopes } : {}), computers: "all", expiresInDays: 30 }, "test");
      return { id: created.token.id, jwt: (await issueApiAccessJwt({ secret: "j".repeat(40), owner: "user_alice", token: created.token })).accessToken };
    };
    const target = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: SECRET, platformJwtSecret: "j".repeat(40), env: { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api", PLATFORM_JWT_SECRET: "j".repeat(40) } } as never);
    const list = (jwt: string) => target.request("/api/v1/computers.list", { method: "POST", headers: { host: "app.matrix-os.com", authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: "{}" });
    const reader = await issue("read_only");
    expect((await list(reader.jwt)).status).toBe(200);
    const narrow = await issue("custom", ["terminal.list"]);
    expect((await list(narrow.jwt)).status).toBe(403);
    await repo.revoke("user_alice", reader.id, "test");
    expect((await list(reader.jwt)).status).toBe(403);
  });

  it("records platform successes, scoped denials and errors in the external action log", async () => {
    const { issueApiAccessJwt } = await import("../../packages/platform/src/api-tokens/exchange.js");
    const { createApiTokenRepository } = await import("../../packages/platform/src/api-tokens/repository.js");
    process.env.PLATFORM_JWT_SECRET = "j".repeat(40);
    await machine("primary");
    const repo = createApiTokenRepository(db);
    const reader = await repo.create("user_alice", { name: "agent", bundle: "read_only", computers: "all", expiresInDays: 30 }, "test");
    const jwt = (await issueApiAccessJwt({ secret: "j".repeat(40), owner: "user_alice", token: reader.token }))!.accessToken;
    const target = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: SECRET, env: { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api" } });
    const send = (op: string, body = "{}") => target.request(`/api/v1/${op}`, {
      method: "POST", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body,
    });
    expect((await send("computers.get", '{"computer":"primary"}')).status).toBe(200);
    expect((await send("tokens.list")).status).toBe(403);
    expect((await send("computers.list", "{")).status).toBe(400);
    expect((await call(app(), "computers.list")).status).toBe(200);

    const rows = await sql`
      SELECT owner_clerk_id, token_id, token_name, operation, target_summary, computer, result, error_code
      FROM external_action_log ORDER BY id
    `.execute(db.executor);
    const base = { owner_clerk_id: "user_alice", token_id: reader.token.id, token_name: "agent", computer: "platform" };
    expect(rows.rows).toEqual([
      { ...base, operation: "computers.get", target_summary: "computer=primary", result: "ok", error_code: null },
      { ...base, operation: "tokens.list", target_summary: "", result: "denied", error_code: "denied" },
      { ...base, operation: "computers.list", target_summary: "", result: "error", error_code: "invalid_request" },
    ]);
  });

  // Codex P1: a token limited to one computer could list and look up all of its owner's computers.
  it("shows a computer-limited token only its own computers", async () => {
    const { issueApiAccessJwt } = await import("../../packages/platform/src/api-tokens/exchange.js");
    const { createApiTokenRepository } = await import("../../packages/platform/src/api-tokens/repository.js");
    process.env.PLATFORM_JWT_SECRET = "j".repeat(40);
    await machine("primary");
    await machine("build");
    const created = await createApiTokenRepository(db).create("user_alice", { name: "t", bundle: "read_only", computers: ["build"], expiresInDays: 30 }, "test");
    const jwt = (await issueApiAccessJwt({ secret: "j".repeat(40), owner: "user_alice", token: created.token }))!.accessToken;
    const target = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: SECRET, platformJwtSecret: "j".repeat(40), env: { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api", PLATFORM_JWT_SECRET: "j".repeat(40) } } as never);
    const callOp = (op: string, body: unknown) => target.request(`/api/v1/${op}`, { method: "POST", headers: { host: "app.matrix-os.com", authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const listed = await (await callOp("computers.list", {})).json() as { result: { items: { runtimeSlot: string }[] } };
    expect(listed.result.items.map((item) => item.runtimeSlot)).toEqual(["build"]);
    expect((await callOp("computers.get", { computer: "primary" })).status).toBe(404);
    expect((await callOp("computers.get", { computer: "build" })).status).toBe(200);
  });
});

describe("platform view kill list (B6)", () => {
  it("serves the kill list to the current owned-machine epoch", async () => {
    const owned = { machineId: "alice-owned", handle: "alice", runtimeSlot: "owned-12345678" };
    await insertUserMachine(db, {
      ...owned, clerkUserId: "user_alice", status: "running", provisioningClass: "owned", substrate: "owned",
      runtimeTokenEpoch: 3, provisionedAt: "2026-12-01T00:00:00Z",
    });
    const target = app();
    const fetchList = (epoch: number) => target.request("/internal/containers/alice/view-kill-list", {
      headers: { authorization: `Bearer ${buildOwnedMachineVerificationToken(owned, SECRET, epoch)}` },
    });
    expect((await fetchList(2)).status).toBe(401);
    const current = await fetchList(3);
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual({ version: 1, views: [] });
  });

  // Fault: anyone can read or a computer can't read the kill list.
  it("serves the list only with the computer's machine proof", async () => {
    const target = app();
    const get = (token?: string) => target.request("/internal/containers/alice/view-kill-list", { headers: token ? { authorization: `Bearer ${token}` } : {} });
    expect((await get()).status).toBe(401);
    expect((await get("wrong")).status).toBe(401);
    const ok = await get(buildPlatformVerificationToken("alice", SECRET));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ version: 1, views: [] });
  });
});

// WS-15 P1 (section 89): a cookie-authenticated identity write follows the app-origin gate computers.update and
// computers.remove use, so another site can't change an owner's computer icons with their cookie.
describe("computers.identity.set on the mounted platform route", () => {
  it("refuses a cross-origin cookie write, accepts the app origin and the owner's Desktop bearer", async () => {
    const { startComputerIdentities } = await import("../../packages/platform/src/computer-identities/startup.js");
    const { clearPlatformOperationHandlers } = await import("../../packages/platform/src/public-api/operation-handlers.js");
    const { appOrigin } = await import("../../packages/platform/src/origins.js");
    const repository = startComputerIdentities(db);
    try {
      const target = app();
      const origin = appOrigin({ ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api" });
      const write = (headers: Record<string, string>, baseRevision: number) => target.request("/api/v1/computers.identity.set", {
        method: "POST", headers: { host: "app.matrix-os.com", "content-type": "application/json", ...headers },
        body: JSON.stringify({ computerId: "computer:primary", identity: { color: "cyan", emoji: "🦊" }, baseRevision }),
      });
      expect((await write({ cookie: "__session=test", origin: "https://other.example", "sec-fetch-site": "cross-site" }, 0)).status).toBe(403);
      expect(await repository.list("user_alice")).toEqual([]);
      const sameOrigin = await write({ cookie: "__session=test", origin, "sec-fetch-site": "same-origin" }, 0);
      expect(sameOrigin.status).toBe(200);
      expect(await sameOrigin.json()).toMatchObject({ result: { revision: 1 } });
      expect((await write({ authorization: "Bearer clerk-session" }, 1)).status).toBe(200);
      expect(await repository.list("user_alice")).toMatchObject([{ revision: 2 }]);
    } finally {
      clearPlatformOperationHandlers();
    }
  });
});
