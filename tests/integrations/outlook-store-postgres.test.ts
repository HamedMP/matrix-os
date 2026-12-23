import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createHmac, randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { parseConnectedIntegrations } from "../../packages/contracts/src/integration-connections.js";
import { createOutlookRuntime } from "../../packages/gateway/src/integrations/outlook/runtime.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createUnavailablePipedreamClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";

const databaseUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const service = "microsoft_outlook";

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { release, wait };
}

type Db = ReturnType<typeof createPlatformDb>;
type Fixture = {
  reconnectDb: Db;
  disconnectDb: Db;
  admin: Kysely<Record<string, never>>;
  schema: string;
  owner: { id: string };
  input: Parameters<Db["outlook"]["link"]>[0];
};

async function withDatabase(check: (fixture: Fixture) => Promise<void>, migrateOutlook = true) {
  if (!databaseUrl || !/(?:^|_)test(?:_|$)/.test(new URL(databaseUrl).pathname.slice(1))) {
    throw new Error("A dedicated Outlook test database is required");
  }
  const schema = `outlook_${randomUUID().replaceAll("-", "")}`;
  const admin = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({
    pool: new pg.Pool({ connectionString: databaseUrl, max: 2, statement_timeout: 7_000 }),
  }) });
  const dialect = (name: string) => new PostgresDialect({ pool: new pg.Pool({
    connectionString: databaseUrl, max: 1, application_name: `${schema}_${name}`,
    options: `-c search_path=${schema} -c statement_timeout=7000`,
  }) });
  const reconnectDb = createPlatformDb({ dialect: dialect("reconnect") });
  const disconnectDb = createPlatformDb({ dialect: dialect("disconnect") });
  try {
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(admin);
    await reconnectDb.migrate();
    if (migrateOutlook) await reconnectDb.outlook.migrate();
    const owner = await reconnectDb.createUser({
      clerkId: "user_owner", handle: "owner", displayName: "Owner",
      email: "owner@example.com", containerId: "owner-machine",
    });
    const input = {
      userId: owner.id, service, account: { id: "microsoft-user", email: "owner@example.com" },
      scopes: ["User.Read", "Mail.ReadWrite"], encrypt: () => "initial",
    } as const;
    await check({ reconnectDb, disconnectDb, admin, schema, owner, input });
  } finally {
    try {
      await Promise.all([reconnectDb.destroy(), disconnectDb.destroy()]);
      await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(admin);
    } finally {
      await admin.destroy();
    }
  }
}

function rollbackRoutes(db: Db, userId: string, appName: string) {
  const webhookSecret = "local-test";
  const email = "legacy@example.test";
  const broadcast = vi.fn();
  const accounts = [{ id: "ap_legacy", app: appName, email }];
  const proxyGet = vi.fn(async () => ({ value: [] }));
  // A rollback doesn't construct the Outlook runtime, even with a migrated database.
  const app = createIntegrationRoutes({
    db, webhookSecret, resolveUserId: async () => userId, broadcast,
    pipedream: {
      ...createUnavailablePipedreamClient(), proxyGet, listAccounts: async () => accounts,
      createConnectToken: async () => ({ token: "fixture", expiresAt: "2099-09-01", connectLinkUrl: "https://qa.example.test" }),
      getOAuthUrl: url => url,
    },
  });
  const connect = () => app.request("/connect", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ service: appName, label: "Selected QA" }),
  });
  const webhook = () => {
    const body = JSON.stringify({ external_user_id: userId, account_id: accounts[0].id, app: appName, email });
    const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
    return app.request("/webhook/connected", { method: "POST", body, headers: { "x-pd-signature": signature } });
  };
  const sync = () => app.request("/sync", { method: "POST" });
  const fallback = () => app.request("/call", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ service: appName, action: appName === service ? "list_messages" : "list_calendars" }),
  });
  return { connect, webhook, sync, fallback, broadcast, proxyGet, accounts };
}

async function mixedRoutes(db: Db, ownerId: string, legacyRetired = true) {
  const proxyGet = vi.fn(async () => ({ value: [] }));
  const listAccounts = vi.fn(async () => []);
  const graph = vi.fn(async (_input: { connectionId: string }) => ({ value: [] }));
  const outlook = await createOutlookRuntime({
    isEnabled: async () => true, isLegacyRetired: async () => true,
    db, legacyRetired, clientId: randomUUID(), clientSecret: "test-only", encryptionKey: Buffer.alloc(32, 4).toString("hex"),
    redirectUri: "https://qa.example.test/api/integrations/outlook/oauth/callback",
    fetcher: async () => { throw new Error("Unexpected network access"); },
  });
  const app = createIntegrationRoutes({
    db, outlook, outlookGraph: graph, webhookSecret: "", resolveUserId: async () => ownerId,
    pipedream: { ...createUnavailablePipedreamClient(), proxyGet, listAccounts },
  });
  const post = (path: string, body: unknown) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { app, post, graph, proxyGet, listAccounts };
}

describe.skipIf(!databaseUrl)("Matrix Outlook persistence on pooled PostgreSQL", () => {
  it.each(["reconnect", "disconnect"] as const)("serializes concurrent reconnect and disconnect when %s arrives first", async first => {
    await withDatabase(async ({ reconnectDb, disconnectDb, admin, schema, owner, input }) => {
      const existing = await reconnectDb.outlook.link(input);
      const reconnect = () => reconnectDb.outlook.link({ ...input, encrypt: () => "new-authorization", replace: {
        connectionId: existing.id, expectedProviderRef: existing.pipedream_account_id,
        graphAccountId: input.account.id,
      } });
      const disconnect = () => disconnectDb.outlook.disconnect(owner.id, existing.id);
      const operations = { reconnect, disconnect };
      const second = first === "reconnect" ? "disconnect" : "reconnect";
      const held = latch();
      const releaseOwner = latch();
      const holder = admin.transaction().execute(async tx => {
        await sql`SELECT id FROM ${sql.id(schema, "users")} WHERE id = ${owner.id} FOR UPDATE`.execute(tx);
        held.release();
        await releaseOwner.wait;
      });
      const pending: Array<Promise<PromiseSettledResult<unknown>[]>> = [];
      try {
        await Promise.race([held.wait, holder]);
        for (const operation of [first, second]) {
          pending.push(Promise.allSettled([operations[operation]()]));
          await vi.waitFor(async () => {
            const result = await sql`SELECT pid FROM pg_stat_activity
              WHERE application_name = ${`${schema}_${operation}`}
                AND wait_event_type = 'Lock' AND query LIKE '%"users"%'`.execute(admin);
            expect(result.rows).toHaveLength(1);
          }, { timeout: 2_000, interval: 20 });
        }
        releaseOwner.release();
        await holder;
        const [[firstResult], [secondResult]] = await Promise.all(pending);
        if (first === "reconnect") {
          expect(firstResult).toMatchObject({ status: "fulfilled", value: { id: existing.id } });
          expect(secondResult).toEqual({ status: "fulfilled", value: true });
        } else {
          expect(firstResult).toEqual({ status: "fulfilled", value: true });
          expect(secondResult).toMatchObject({ status: "rejected", reason: { code: "consent_required" } });
        }
        await expect(reconnectDb.getConnectedService(existing.id)).resolves.toMatchObject({ status: "revoked" });
        const result = await sql<{ count: number }>`SELECT count(*)::int AS count
          FROM ${sql.id(schema, "matrix_outlook_grants")} WHERE user_id = ${owner.id}`.execute(admin);
        expect(result.rows).toEqual([{ count: 0 }]);
      } finally {
        releaseOwner.release();
        await Promise.allSettled([holder, ...pending]);
      }
    });
  }, 15_000);

  it.each(["handoff", "delete"] as const)("keeps legacy DELETE and same-ID migration consistent when %s wins", async first => {
    await withDatabase(async ({ reconnectDb: db, disconnectDb, admin, schema, owner, input }) => {
      const legacy = await db.connectService({
        userId: owner.id, service, pipedreamAccountId: "ap_legacy", accountLabel: "Work", scopes: [],
      });
      const handoff = () => db.outlook.link({ ...input, replace: {
        connectionId: legacy.id, expectedProviderRef: legacy.pipedream_account_id, graphAccountId: input.account.id,
      } });
      const started = latch();
      const finish = latch();
      const revokeAccount = vi.fn(async () => { started.release(); await finish.wait; });
      const broadcast = vi.fn();
      const app = createIntegrationRoutes({
        db: disconnectDb, webhookSecret: "", resolveUserId: async () => owner.id, broadcast,
        pipedream: { ...createUnavailablePipedreamClient(), revokeAccount },
      });
      const pending = Promise.resolve(app.request(`/${legacy.id}`, { method: "DELETE" }));
      try {
        await Promise.race([started.wait, pending]);
        expect(revokeAccount).toHaveBeenCalledWith("ap_legacy");
        if (first === "handoff") await handoff();
      } finally {
        finish.release();
      }
      const response = await pending;
      const row = await db.getConnectedService(legacy.id);
      const grants = await sql`SELECT connection_id FROM ${sql.id(schema, "matrix_outlook_grants")}
        WHERE user_id = ${owner.id}`.execute(admin);
      if (first === "handoff") {
        expect(response.status).toBe(409);
        expect(broadcast).not.toHaveBeenCalled();
        expect(row).toMatchObject({ status: "active", pipedream_account_id: `matrix_outlook_${legacy.id}` });
        expect(grants.rows).toEqual([{ connection_id: legacy.id }]);
        await expect(db.outlook.getGrant(owner.id, service, legacy.id)).resolves.toMatchObject({ encrypted: "initial" });
      } else {
        expect(response.status).toBe(200);
        expect(broadcast).toHaveBeenCalledWith({ type: "integration:disconnected", service, id: legacy.id });
        await expect(handoff()).rejects.toMatchObject({ code: "consent_required" });
        expect(row?.status).toBe("revoked");
        expect(grants.rows).toEqual([]);
      }
      const fresh = await db.outlook.link({ ...input, encrypt: () => "fresh" });
      expect(fresh.id === legacy.id).toBe(first === "handoff");
      await expect(db.outlook.getGrant(owner.id, service, fresh.id)).resolves.toMatchObject({ encrypted: "fresh" });
    });
  }, 15_000);

  it("recovers an already stranded revoked authorization without reviving the saved ID", async () => {
    await withDatabase(async ({ reconnectDb: db, admin, schema, owner, input }) => {
      const stale = await db.outlook.link(input);
      // Simulate a historical delayed disconnect that only changed the projection.
      await sql`UPDATE ${sql.id(schema, "connected_services")} SET status = 'revoked' WHERE id = ${stale.id}`.execute(admin);
      const fresh = await db.outlook.link({ ...input, encrypt: () => "fresh" });
      expect(fresh.id).not.toBe(stale.id);
      await expect(db.getConnectedService(stale.id)).resolves.toMatchObject({ status: "revoked" });
      const grants = await sql`SELECT connection_id FROM ${sql.id(schema, "matrix_outlook_grants")}
        WHERE user_id = ${owner.id}`.execute(admin);
      expect(grants.rows).toEqual([{ connection_id: fresh.id }]);
    });
  }, 15_000);

  it.each([
    ["webhook", service, true],
    ["sync", "microsoft_outlook_calendar", false],
    ["fallback", service, true],
  ] as const)("rejects retired references during rollback via %s", async (entry, appName, cleaned) => {
    await withDatabase(async ({ reconnectDb: db, owner, input }) => {
      await db.updatePipedreamExternalId(owner.id, owner.id);
      const legacy = await db.connectService({
        userId: owner.id, service: appName, pipedreamAccountId: "ap_legacy", accountLabel: "Work", scopes: [],
      });
      await db.outlook.link({ ...input, service: appName, replace: {
        connectionId: legacy.id, expectedProviderRef: legacy.pipedream_account_id, graphAccountId: input.account.id,
      } });
      if (cleaned) await db.outlook.markLegacyCleaned(owner.id, legacy.pipedream_account_id);
      await db.outlook.disconnect(owner.id, legacy.id);
      const routes = rollbackRoutes(db, owner.id, appName);
      expect((await routes.connect()).status).toBe(200);
      const response = await routes[entry]();
      expect(response.status).toBe(entry === "fallback" ? 404 : 200);
      if (entry === "sync") expect(await response.json()).toMatchObject({ synced: 0, services: [] });
      expect(routes.broadcast).not.toHaveBeenCalled();
      expect(routes.proxyGet).not.toHaveBeenCalled();
      await expect(db.listConnectedServices(owner.id)).resolves.toEqual([]);

      routes.accounts.push({ id: "ap_new", app: appName, email: "new@example.test" });
      expect(await (await routes.sync()).json()).toMatchObject({ synced: 1, services: [{ service: appName }] });
      await expect(db.listConnectedServices(owner.id)).resolves.toMatchObject([
        { pipedream_account_id: "ap_new", account_label: "Selected QA" },
      ]);
      expect(routes.broadcast).toHaveBeenCalledTimes(1);
      expect(routes.broadcast).toHaveBeenCalledWith({ type: "integration:connected", service: appName, accountLabel: "Selected QA" });
    });
  }, 15_000);

  it("allows rollback imports when the optional Outlook migration never ran", async () => {
    await withDatabase(async ({ reconnectDb: db, owner }) => {
      const routes = rollbackRoutes(db, owner.id, service);
      expect(await (await routes.sync()).json()).toMatchObject({ synced: 1, services: [{ service }] });
    }, false);
  });

  it("checks retirement after a handoff already waiting on the connection lock", async () => {
    await withDatabase(async ({ reconnectDb: db, disconnectDb, admin, schema, owner, input }) => {
      await db.updatePipedreamExternalId(owner.id, owner.id);
      const legacy = await db.connectService({
        userId: owner.id, service, pipedreamAccountId: "ap_legacy", accountLabel: "Work", scopes: [],
      });
      const routes = rollbackRoutes(disconnectDb, owner.id, service);
      const waiting = async (client: string) => vi.waitFor(async () => {
        const result = await sql`SELECT pid FROM pg_stat_activity
          WHERE application_name = ${`${schema}_${client}`} AND wait_event_type = 'Lock'`.execute(admin);
        expect(result.rows).toHaveLength(1);
      }, { timeout: 2_000, interval: 20 });
      const held = latch();
      const release = latch();
      const holder = admin.transaction().execute(async tx => {
        await sql`SELECT id FROM ${sql.id(schema, "connected_services")} WHERE id = ${legacy.id} FOR UPDATE`.execute(tx);
        held.release();
        await release.wait;
      });
      const pending: Promise<unknown>[] = [holder];
      try {
        await Promise.race([held.wait, holder]);
        const handoff = db.outlook.link({ ...input, replace: {
          connectionId: legacy.id, expectedProviderRef: legacy.pipedream_account_id, graphAccountId: input.account.id,
        } });
        pending.push(handoff);
        await waiting("reconnect");
        const webhook = Promise.resolve(routes.webhook());
        pending.push(webhook);
        await waiting("disconnect");
        release.release();
        await holder;
        const linked = await handoff;
        expect((await webhook).status).toBe(200);
        expect(routes.broadcast).not.toHaveBeenCalled();
        await expect(db.listConnectedServices(owner.id)).resolves.toEqual([linked]);
      } finally {
        release.release();
        await Promise.allSettled(pending);
      }
    });
  }, 15_000);

  it("requires reconnection across inventory, status and app readiness without changing rollback state", async () => {
    await withDatabase(async ({ reconnectDb: db, owner, input }) => {
      const legacy = await db.connectService({
        userId: owner.id, service, pipedreamAccountId: "ap_legacy", accountLabel: "Work", scopes: [],
      });
      const { app, post } = await mixedRoutes(db, owner.id);
      const status = `/${legacy.id}/status`;
      const expected = { id: legacy.id, status: "reconnect_required", outlook_connection: "legacy" };
      const inventory = await (await app.request("/")).json();
      expect.soft(inventory).toMatchObject([expected]);
      expect.soft(parseConnectedIntegrations(inventory)).toMatchObject([{ id: legacy.id, status: "reconnect_required" }]);
      expect.soft(await (await app.request(status)).json()).toMatchObject(expected);
      expect.soft(await (await post("/sync", {})).json()).toMatchObject({ services: [expected] });

      const created = await post("/apps", { name: "Mail", slug: "mail", integrations: { required: [service] } });
      expect(created.status).toBe(201);
      const userApp = await created.json();
      const missing = { ready: false, connected: [], missing: [service] };
      expect.soft(userApp.integration_status).toEqual(missing);
      const detail = async () => (await (await app.request(`/apps/${userApp.id}`)).json()).integration_status;
      expect.soft(await detail()).toEqual(missing);

      const allowed = await mixedRoutes(db, owner.id, false);
      expect(await (await allowed.app.request(status)).json()).toMatchObject({ status: "active" });
      await db.outlook.link(input);
      expect(await detail()).toEqual({ ready: true, connected: [service], missing: [] });
      await db.disconnectService(legacy.id);
      expect(await (await app.request(status)).json()).toMatchObject({ status: "revoked" });
    });
  }, 15_000);

  it.each([service, "microsoft_outlook_calendar"] as const)("pins explicit %s IDs across mixed rows without retargeting saved reads", async appName => {
    await withDatabase(async ({ reconnectDb: db, owner, input }) => {
      const label = "Work";
      const target = await db.outlook.link({ ...input, service: appName, label });
      const other = await db.outlook.link({ ...input, service: appName, label, account: { id: "second", email: "other@example.test" } });
      const legacy = await db.connectService({
        userId: owner.id, service: appName, pipedreamAccountId: "ap_legacy", accountLabel: label, scopes: [],
      });
      const { post, graph, proxyGet, listAccounts } = await mixedRoutes(db, owner.id);
      const action = appName === service ? "list_messages" : "list_calendars";
      const base = { service: appName, action };
      const accountBinding = { service: appName, accountLabel: label, connectionId: target.id, expectedEmail: target.account_email };
      const bound = { ...base, label, accountBinding };
      expect((await post("/call", { ...base, connectionId: target.id })).status).toBe(200);
      expect((await post("/call", { ...base, label, connectionId: target.id })).status).toBe(200);
      expect((await post("/read-call", { ...base, label, connectionId: target.id })).status).toBe(200);
      expect((await post("/read-call", bound)).status).toBe(200);
      expect(graph).toHaveBeenCalledTimes(4);
      for (const [request] of graph.mock.calls) {
        expect(request).toMatchObject({ connectionId: target.id, service: appName, userId: owner.id, action });
      }
      for (const path of ["/call", "/read-call"]) {
        expect((await post(path, { ...base, label })).status).toBe(409);
        const retired = await post(path, { ...base, label, connectionId: legacy.id });
        expect(retired.status).toBe(409);
        expect(await retired.json()).toMatchObject({ code: "consent_required" });
        expect((await post(path, { ...base, label: "Wrong", connectionId: target.id })).ok).toBe(false);
      }
      expect((await post("/read-call", { ...bound, connectionId: other.id })).status).toBe(403);
      expect((await post("/read-call", { ...bound, accountBinding: { ...accountBinding, expectedEmail: other.account_email } })).status).toBe(403);
      await db.outlook.disconnect(owner.id, target.id);
      expect((await post("/read-call", bound)).ok).toBe(false);
      expect((await post("/call", { ...base, label, connectionId: target.id })).status).toBe(403);
      expect(graph).toHaveBeenCalledTimes(4);
      expect(proxyGet).not.toHaveBeenCalled();
      expect(listAccounts).not.toHaveBeenCalled();
    });
  }, 15_000);

  it("rechecks owner and service switches on live routes while preserving exact grants and disconnect", async () => {
    await withDatabase(async ({ reconnectDb: db, owner, input }) => {
      let mail = true;
      let retired = false;
      const legacy = await db.connectService({
        userId: owner.id, service, pipedreamAccountId: "ap_legacy", accountLabel: "Legacy", scopes: [],
      });
      await db.updatePipedreamExternalId(owner.id, owner.id);
      const native = await db.outlook.link({ ...input, label: "Matrix" });
      const graph = vi.fn(async () => ({ value: [] }));
      const proxyGet = vi.fn(async () => ({ value: [] }));
      const pipedream = { ...createUnavailablePipedreamClient(), proxyGet };
      const outlook = await createOutlookRuntime({
        db, legacyRetired: true, clientId: randomUUID(), clientSecret: "test-only", encryptionKey: Buffer.alloc(32, 4).toString("hex"),
        redirectUri: "https://qa.example.test/api/integrations/outlook/oauth/callback",
        isEnabled: async (user, candidate) => mail && user === owner.id && candidate === service,
        isLegacyRetired: async () => retired,
      });
      const app = createIntegrationRoutes({
        db, outlook, outlookGraph: graph, webhookSecret: "", resolveUserId: async () => owner.id, pipedream,
      });
      const core = createCoreConnectedApps({ db, pipedream, outlookGraph: graph, outlookPolicy: outlook.policy });
      const list = async () => (await core.list(owner.id)).map(row => row.connectionId);
      const read = (path: string, row: typeof native) => app.request(path, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ service, action: "list_messages", label: row.account_label, connectionId: row.id }),
      });
      const coreRead = (connectionId: string) => core.call({
        userId: owner.id, connectionId, action: "list_messages", signal: AbortSignal.timeout(2_000),
      });
      expect((await read("/call", legacy)).status).toBe(200);
      expect(await list()).toEqual(expect.arrayContaining([native.id, legacy.id]));
      retired = true;
      expect(await list()).toEqual([native.id]);
      expect((await read("/read-call", legacy)).status).toBe(409);
      await expect(coreRead(legacy.id)).rejects.toMatchObject({ code: "unavailable" });
      expect((await read("/read-call", native)).status).toBe(200);
      await coreRead(native.id);
      expect(graph).toHaveBeenCalledTimes(2);
      mail = false;
      expect(await list()).toEqual([legacy.id]);
      expect((await read("/call", native)).ok).toBe(false);
      expect((await read("/read-call", native)).ok).toBe(false);
      await expect(coreRead(native.id)).rejects.toMatchObject({ code: "unavailable" });
      await expect(outlook.lifecycle.accessToken(owner.id, service, native.id)).rejects.toMatchObject({ code: "unavailable" });
      expect(graph).toHaveBeenCalledTimes(2);
      expect(proxyGet).toHaveBeenCalledTimes(1);
      expect((await read("/read-call", legacy)).status).toBe(200);
      const paused = await (await app.request(`/${native.id}/status`)).json();
      expect(paused).toMatchObject({ status: "reconnect_required" });
      expect(paused).not.toHaveProperty("outlook_connection");
      const inventory = await (await app.request("/")).json();
      expect(parseConnectedIntegrations(inventory).every(row => !row.outlookConnection)).toBe(true);
      await expect(db.outlook.getGrant(owner.id, service, native.id)).resolves.toMatchObject({ encrypted: "initial" });
      mail = true;
      expect((await read("/read-call", native)).status).toBe(200);
      expect(await (await app.request(`/${native.id}/status`)).json()).toMatchObject({
        id: native.id, status: "active", outlook_connection: "matrix", outlook_authorization_id: native.outlook_authorization_id,
      });
      mail = false;
      expect((await app.request(`/${native.id}`, { method: "DELETE" })).status).toBe(200);
      await expect(db.outlook.getGrant(owner.id, service, native.id)).resolves.toBeNull();
    });
  }, 15_000);

  it("classifies consumed and expired callbacks without hiding storage or provider failures", async () => {
    await withDatabase(async ({ reconnectDb: db, admin, schema, owner }) => {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: "private-provider-data" }, { status: 500 }));
      const outlook = await createOutlookRuntime({
        db, isEnabled: async () => true, clientId: randomUUID(), clientSecret: "test-only", fetcher,
        encryptionKey: Buffer.alloc(32, 4).toString("hex"), redirectUri: "https://qa.example.test/api/integrations/outlook/oauth/callback",
      });
      const app = createIntegrationRoutes({ db, outlook, webhookSecret: "", resolveUserId: async () => owner.id });
      const start = async () => {
        const url = new URL(await outlook.lifecycle.start({ userId: owner.id, service }));
        const launch = await app.request("/outlook/oauth/authorize" + url.search);
        expect(launch.status).toBe(302);
        const cookie = launch.headers.get("set-cookie")!.split(";")[0];
        const state = url.searchParams.get("state")!;
        return (cancel = false) => app.request("/outlook/oauth/callback", {
          method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie },
          body: new URLSearchParams({
            state, ...(cancel ? { error: "access_denied", error_description: "private-tenant-detail" } : { code: "mock-code" }),
          }),
        });
      };
      const canceled = await start();
      const denied = await canceled(true);
      expect(denied.status).toBe(400);
      const message = await denied.text();
      expect(message).toContain("ask your administrator");
      expect(message).toContain("Try again from Matrix.");
      expect(message).not.toContain("private-tenant-detail");
      const replay = await canceled();
      const expired = await start();
      await sql`UPDATE ${sql.id(schema, "matrix_outlook_attempts")} SET expires_at = now() - interval '1 minute'
        WHERE user_id = ${owner.id}`.execute(admin);
      for (const response of [replay, await expired()]) {
        expect.soft(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: "Connection unavailable. Start again from Matrix." });
      }
      expect(fetcher).not.toHaveBeenCalled();
      const unavailable = await start();
      vi.spyOn(db.outlook, "consumeAttempt").mockRejectedValueOnce(new Error("private-storage-data"));
      const storageFailure = await unavailable();
      const providerFailure = await (await start())();
      for (const response of [storageFailure, providerFailure]) {
        expect(response.status).toBe(502);
        expect(await response.text()).not.toContain("private-");
      }
      expect(fetcher).toHaveBeenCalledTimes(1);
      await expect(db.listConnectedServices(owner.id)).resolves.toEqual([]);
    });
  }, 15_000);
});
