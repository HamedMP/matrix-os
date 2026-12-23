import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConnectedIntegrations } from "../../packages/contracts/src/integration-connections.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createUnavailablePipedreamClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createOutlookRuntime } from "../../packages/gateway/src/integrations/outlook/runtime.js";

const service = "microsoft_outlook";
const redirectUri = "https://app.matrix-os.com/api/integrations/outlook/oauth/callback";

describe("Outlook lifecycle through the existing integration routes", () => {
  let db: ReturnType<typeof createPlatformDb>;
  let ownerId: string;

  beforeEach(async () => {
    db = createPlatformDb({ dialect: (await createTestPGlite()).dialect });
    await db.migrate();
    ownerId = (await db.createUser({
      clerkId: "user_owner", handle: "owner", displayName: "Owner",
      email: "owner@example.com", containerId: "owner-machine",
    })).id;
  });

  afterEach(async () => {
    await db?.destroy();
  });

  it("lists and uses the selected Calendar account when no Pipedream client is installed", async () => {
    const calendar = "microsoft_outlook_calendar";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, token_type: "Bearer" }))
      .mockResolvedValueOnce(Response.json({ id: "graph-calendar", mail: "owner@example.test" }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: "calendar" }] }))
      .mockResolvedValueOnce(Response.json({ id: "focus" }, { status: 201 }));
    const outlook = await createOutlookRuntime({
      db, clientId: "99c876a4-a5bd-4ad4-82ab-80a7d58ca7ad", clientSecret: "client-secret",
      encryptionKey: Buffer.alloc(32, 23).toString("hex"), redirectUri, fetcher,
    });
    const app = createIntegrationRoutes({
      db, webhookSecret: "", outlook, outlookGraph: outlook.graph, pipedreamAvailable: false,
      resolveUserId: async () => ownerId,
    });
    const post = (path: string, payload: unknown) => app.request(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const available = await (await app.request("/available")).json() as Array<{ id: string }>;
    expect.soft(available.map(entry => entry.id)).toEqual(expect.arrayContaining([service, calendar]));
    expect(available.map(entry => entry.id)).not.toContain("google_docs");
    const start = await post("/connect", { service: calendar, label: "Test" });
    expect(start.status).toBe(200);
    const url = new URL((await start.json()).url);
    const launch = await app.request("/outlook/oauth/authorize" + url.search);
    expect(launch.status).toBe(302);
    const scope = new URL(launch.headers.get("location")!).searchParams.get("scope")!.split(" ");
    expect(scope).toContain("https://graph.microsoft.com/Calendars.ReadWrite");
    expect(scope).not.toContain("https://graph.microsoft.com/Mail.ReadWrite");
    const complete = await app.request("/outlook/oauth/callback", {
      method: "POST", headers: {
        "content-type": "application/x-www-form-urlencoded", Cookie: launch.headers.get("set-cookie")!.split(";")[0],
      },
      body: new URLSearchParams({ state: url.searchParams.get("state")!, code: "mock-code" }),
    });
    expect(complete.status).toBe(200);
    const [connection] = (await (await post("/sync?service=" + calendar, {})).json()).services;
    const selected = { service: calendar, label: "Test", connectionId: connection.id };
    const read = await post("/read-call", { ...selected, action: "list_calendars" });
    expect.soft(read.status).toBe(200);
    expect.soft(await read.json()).toMatchObject({ data: { value: [{ id: "calendar" }] } });
    const write = await post("/call", { ...selected, action: "create_event", params: {
      calendarId: "calendar", subject: "Focus", startDateTime: "2026-11-27T10:00:00Z", endDateTime: "2026-11-27T11:00:00Z",
    } });
    expect.soft(write.status).toBe(200);
    expect.soft(await write.json()).toMatchObject({ data: { id: "focus" } });
    expect((await app.request("/" + connection.id, { method: "DELETE" })).status).toBe(200);
    expect((await post("/read-call", { ...selected, action: "list_calendars" })).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect((await db.getUserById(ownerId))?.pipedream_external_id).toBeNull();
  });

  it("connects, performs an exact scoped read, refreshes and disconnects without Pipedream", async () => {
    const tokens = { access_token: "access", refresh_token: "refresh", expires_in: 3600, token_type: "Bearer" };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json({ id: "graph-id", mail: "outlook@example.com" }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: "message" }] }))
      .mockResolvedValueOnce(Response.json({ ...tokens, refresh_token: "refreshed" }));
    const outlook = await createOutlookRuntime({
      db, clientId: "99c876a4-a5bd-4ad4-82ab-80a7d58ca7ad", clientSecret: "client-secret",
      encryptionKey: Buffer.alloc(32, 19).toString("hex"), redirectUri, fetcher,
    });
    const pipedream = createUnavailablePipedreamClient();
    const app = createIntegrationRoutes({
      db, pipedream, webhookSecret: "", outlook, outlookGraph: outlook.graph, pipedreamAvailable: false,
      resolveUserId: async context => context.req.header("x-test-owner") === "owner" ? ownerId : null,
    });
    const req = (path: string, method = "GET", body?: unknown) => app.request(path, {
      method, headers: { "x-test-owner": "owner", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const started = await req("/connect", "POST", { service, label: "Work", redirectUri: "matrixos://integrations" });
    expect(started.status).toBe(200);
    const authorize = new URL((await started.json()).url);
    const launchPath = "/outlook/oauth/authorize" + authorize.search;
    expect((await app.request(launchPath)).status).toBe(401);
    const launch = await req(launchPath);
    expect(launch.status).toBe(302);
    const browserCookie = launch.headers.get("set-cookie")!;
    expect(browserCookie).toContain("SameSite=None");
    expect(browserCookie).toContain("HttpOnly");
    const complete = await app.request("/outlook/oauth/callback", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", Cookie: browserCookie.split(";")[0] },
      body: new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "microsoft-code" }),
    });
    expect(complete.status).toBe(303);
    expect(complete.headers.get("location")).toBe("matrixos://integrations");
    const [connection] = await (await req("/")).json();
    expect(connection).toMatchObject({ service, account_label: "Work", account_email: "outlook@example.com", outlook_connection: "matrix" });
    expect(connection.outlook_authorization_id).toEqual(expect.any(String));
    expect(connection).not.toHaveProperty("pipedream_account_id");
    const synced = await (await req("/sync", "POST")).json();
    expect(synced.services).toMatchObject([{ id: connection.id, outlook_authorization_id: connection.outlook_authorization_id }]);
    expect(parseConnectedIntegrations(synced)).toMatchObject([
      { id: connection.id, outlookAuthorizationId: connection.outlook_authorization_id },
    ]);
    const binding = { connectionId: connection.id, service, accountLabel: "Work", expectedEmail: "outlook@example.com" };
    const read = await req("/read-call", "POST", { service, action: "list_messages", label: "Work", accountBinding: binding });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ data: { value: [{ id: "message" }] } });
    expect((await req(`/${connection.id}/refresh`, "POST")).status).toBe(200);
    expect((await req(`/${connection.id}`, "DELETE")).status).toBe(200);
    expect(await (await req("/")).json()).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect((await db.getUserById(ownerId))?.pipedream_external_id).toBeNull();
  });
});
