import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { appIntegrationReplyBytes, hasCompletedIntegrationConnection, isGoogleWorkspaceAuthorizeUrl,
  nativeMobileTargetPolicy, parseAvailableIntegrations, parseConnectedIntegrations } from "@matrix-os/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createAppCapabilityRoutes } from "../../packages/gateway/src/app-capabilities/routes.js";
import { createBotIntegrationClient } from "../../packages/gateway/src/bots/integration-client.js";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { registerCoreOwnerApprovalRoutes } from "../../packages/gateway/src/integrations/custom-mcp/core-owner-approval-routes.js";
import { CoreToolService, type CoreCaller } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import { GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const service = "google_contacts";
const origin = "https://matrix.example.test";
const clientId = "407-contacts.apps.googleusercontent.com";
const scope = "https://www.googleapis.com/auth/contacts";
const fields = "names,emailAddresses,phoneNumbers,organizations,birthdays,metadata";
const api = "https://people.googleapis.com";
const post = (body: Record<string, unknown> = {}) => ({ method: "POST",
  headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

it("connects the selected Contacts account and preserves its read, approval, and legacy cleanup paths", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_contacts", handle: "contacts-owner", displayName: "Contacts owner",
    email: "owner@example.test", containerId: "container_contacts" })).id;
  const other = (await db.createUser({ clerkId: "user_other", handle: "other-owner", displayName: "Other owner",
    email: "other@example.test", containerId: "container_other" })).id;
  const legacy = await db.connectService({ userId: owner, service, pipedreamAccountId: "fixture_legacy_contacts",
    accountLabel: "Work", scopes: [] });
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let enabled = false;
  let retired = false;
  let activeOwner = owner;
  const configured = await createConfiguredGoogleWorkspace({ db, googleDrive: { contactsClientId: clientId,
    contactsClientSecret: "contacts-fixture-secret", redirectUri: origin + GOOGLE_WORKSPACE_CALLBACK,
    encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    isEnabled: async (uid, app) => enabled && uid === owner && app === service,
    isLegacyRetired: async (uid, app) => retired && uid === owner && app === service,
    admit: async (_uid, work) => work() });

  try {
    const dependencies = { db, webhookSecret: "", resolveUserId: async () => activeOwner, googleWorkspace: configured.runtime };
    const app = createIntegrationRoutes(dependencies);
    const previous = parseConnectedIntegrations(await (await app.request("/")).json());
    const redirectUri = nativeMobileTargetPolicy().integrationRedirectUri;
    const start = () => app.request("/connect", post({ service, label: "Work", redirectUri }));
    expect((await start()).status).toBe(503);
    enabled = true;
    const connect = async () => {
      const response = await start();
      expect(response.status).toBe(200);
      const launch = new URL((await response.json()).url);
      expect(isGoogleWorkspaceAuthorizeUrl(launch.href, service, origin)).toBe(true);
      const browser = await app.request(launch.pathname.slice("/api/integrations".length) + launch.search);
      expect(browser.status).toBe(302);
      const google = new URL(browser.headers.get("location")!);
      expect(google.searchParams.get("client_id")).toBe(clientId);
      expect(google.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", scope]);
      fetcher.mockResolvedValueOnce(Response.json({ access_token: "fixture-contacts-access", refresh_token: "fixture-contacts-refresh",
        expires_in: 3600, token_type: "Bearer", scope: `openid email ${scope}` }));
      fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-contacts-owner", email: "contacts@example.test", email_verified: true }));
      const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
      const callback = await app.request(`/google-workspace/oauth/callback${launch.search}&code=contacts-fixture-code`, { headers: { cookie } });
      expect(callback.headers.get("location")).toBe(redirectUri);
    };
    await connect();
    const direct = (await db.listConnectedServices(owner)).find(connection => connection.id !== legacy.id)!;
    expect(direct).toMatchObject({ account_label: "Work", account_email: "contacts@example.test", service });
    await connect();
    expect((await db.listConnectedServices(owner)).map(connection => connection.id).sort()).toEqual([legacy.id, direct.id].sort());
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    const current = parseConnectedIntegrations(await (await app.request("/sync", post())).json());
    expect(hasCompletedIntegrationConnection(previous, service, current)).toBe(true);
    expect(parseAvailableIntegrations(await (await app.request("/available")).json())).toContainEqual(
      expect.objectContaining({ id: service, logoUrl: "https://www.gstatic.com/images/branding/product/2x/contacts_2022_48dp.png" }),
    );
    fetcher.mockClear();

    const selection = { service, label: "Work", connectionId: direct.id };
    const read = { ...selection, action: "get_contact", params: { personId: "c123" } };
    activeOwner = other;
    expect((await app.request("/read-call", post(read))).ok).toBe(false);
    activeOwner = owner;
    expect((await app.request("/read-call", post({ ...read, connectionId: undefined }))).status).toBe(409);
    expect((await app.request("/read-call", post({ ...read, params: { personId: "../other" } }))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();

    const person = { resourceName: "people/c123", names: [{ givenName: "Andrea" }] };
    const reads = [
      { action: "list_contacts", params: { limit: 6, pageToken: "page+/=", syncToken: "sync+/=" }, path: "/v1/people/me/connections",
        query: { personFields: fields, pageSize: "6", requestSyncToken: "true", pageToken: "page+/=", syncToken: "sync+/=" },
        result: { connections: [person], nextSyncToken: "next-sync" } },
      { action: "get_contact", params: read.params, path: "/v1/people/c123", query: { personFields: fields }, result: person },
      { action: "list_contact_groups", params: { limit: 7, pageToken: "groups+/=" }, path: "/v1/contactGroups",
        query: { pageSize: "7", pageToken: "groups+/=" }, result: { contactGroups: [{ name: "Team" }], nextPageToken: "next-group" } },
    ];
    for (const { action, params, path, query, result } of reads) {
      fetcher.mockResolvedValueOnce(Response.json(result));
      expect(await (await app.request("/read-call", post({ ...selection, action, params }))).json()).toMatchObject({ data: result });
      const [url, options] = fetcher.mock.lastCall!;
      const target = new URL(String(url));
      expect(target.origin + target.pathname).toBe(api + path);
      expect(Object.fromEntries(target.searchParams)).toEqual(query);
      expect(options).toMatchObject({ method: "GET", redirect: "error", body: undefined });
      expect(new Headers(options?.headers).get("authorization")).toBe("Bearer fixture-contacts-access");
    }

    const connectedApps = createCoreConnectedApps({ db, googleWorkspace: configured.runtime });
    const createAction = "create_contact";
    const params = { givenName: "Andrea", familyName: "Díaz", email: "andrea@example.test", phone: "+442079460100" };
    expect((await app.request("/read-call", post({ ...selection, action: createAction, params }))).status).toBe(403);
    expect(await connectedApps.list(owner)).toMatchObject([{ connectionId: direct.id, serviceId: service, tools: [
      ...reads.map(({ action }) => ({ name: action, risk: "read" })), { name: createAction, risk: "write" },
    ] }]);
    const listServers = async () => [];
    const core = new CoreToolService({ apps: connectedApps, approvals: db,
      broker: { list: listServers, describe: vi.fn(), callSelectedTool: vi.fn() } });
    const coreService = (await core.listServices(owner)).find(entry => entry.serverId === direct.id)!;
    const coreCaller: CoreCaller = { userId: owner, actorId: "user_contacts", entryPoint: "external_mcp", externalClientId: "contacts-client" };
    const approvals = new Hono();
    registerCoreOwnerApprovalRoutes(approvals, { store: db, listServers,
      serviceSlugs: ownerId => core.serviceSlugs(ownerId), requireUser: async () => activeOwner });
    const write = { service: coreService.service, tool: createAction, arguments: params };
    const pending = await core.callTool(coreCaller, write);
    if (pending.status !== "pending_approval") throw new Error("Missing Contacts approval");
    const approvalRoute = `/core/external-approvals/${pending.approvalId}`;
    activeOwner = other;
    expect((await approvals.request(approvalRoute, post({ decision: "approve" }))).status).toBe(409);
    activeOwner = owner;
    expect(await (await approvals.request(approvalRoute, post({ decision: "approve" }))).json()).toEqual({ status: "approved" });
    const approved = { ...write, approvalId: pending.approvalId };
    await expect(core.callTool(coreCaller, { ...approved, arguments: { ...params, email: "changed@example.test" } }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockResolvedValueOnce(Response.json(person));
    await expect(core.callTool(coreCaller, approved)).resolves.toMatchObject({ status: "ok", text: expect.stringContaining(person.resourceName) });
    await expect(core.callTool(coreCaller, approved)).rejects.toMatchObject({ code: "forbidden" });
    const [createUrl, createOptions] = fetcher.mock.lastCall!;
    const createTarget = new URL(String(createUrl));
    expect(createTarget.origin + createTarget.pathname).toBe(api + "/v1/people:createContact");
    expect(Object.fromEntries(createTarget.searchParams)).toEqual({ personFields: "names,emailAddresses,phoneNumbers,metadata" });
    expect(createOptions).toMatchObject({ method: "POST", redirect: "error", body: JSON.stringify({
      names: [{ givenName: "Andrea", familyName: "Díaz" }], emailAddresses: [{ value: "andrea@example.test" }],
      phoneNumbers: [{ value: "+442079460100" }],
    }) });
    expect(fetcher).toHaveBeenCalledTimes(4);

    retired = true;
    const revokeAccount = vi.fn(async () => undefined);
    const proxyGet = vi.fn();
    const listAccounts = vi.fn(async () => [{ id: "late_legacy", app: service }]);
    const pipedream = { revokeAccount, proxyGet, listAccounts, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const withLegacy = createIntegrationRoutes({ ...dependencies, pipedream });
    expect((await withLegacy.request("/read-call", post({ ...read, connectionId: legacy.id }))).status).toBe(409);
    const scoped = await withLegacy.request(`/sync?service=${service}`, post());
    expect(await scoped.json()).toMatchObject({ synced: 0, services: expect.arrayContaining([
      expect.objectContaining({ id: direct.id, status: "active" }),
      expect.objectContaining({ id: legacy.id, status: "reconnect_required" }),
    ]) });
    expect(listAccounts).not.toHaveBeenCalled();
    expect(await (await withLegacy.request("/sync", post())).json()).toMatchObject({ synced: 0 });
    expect(listAccounts).toHaveBeenCalledOnce();
    expect(proxyGet).not.toHaveBeenCalled();
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledExactlyOnceWith("fixture_legacy_contacts");
    expect((await db.getConnectedService(direct.id))?.status).toBe("active");

    const home = await mkdtemp(join(tmpdir(), "matrix-contacts-app-"));
    try {
      await mkdir(join(home, "apps/contacts-test"), { recursive: true });
      await mkdir(join(home, "system"));
      await writeFile(join(home, "apps/contacts-test/matrix.json"), JSON.stringify({
        name: "Contacts test", slug: "contacts-test", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
        scope: "personal", listingTrust: "community",
      }));
      await writeFile(join(home, "system/app-capabilities.json"), JSON.stringify({
        apps: { "contacts-test": { services: { [service]: [read.action] } } },
      }));
      const installedApp = createAppCapabilityRoutes({
        homePath: home, ownerIds: [owner], resolveOwner: () => owner, aiAllowed: async () => false,
        integrations: createBotIntegrationClient(async (_owner, request) => app.request(request.path, request.method === "POST"
          ? { ...post(request.body), signal: request.signal } : { signal: request.signal })),
      });
      const invoke = (action: string, params: Record<string, unknown>) => installedApp.request("/", post({
        app: "contacts-test", input: { kind: "integrations.call", service, action, label: "Work", params },
      }));
      expect((await invoke(createAction, params)).status).toBe(403);
      expect(fetcher).toHaveBeenCalledTimes(4);
      fetcher.mockResolvedValueOnce(Response.json(person));
      expect(await (await invoke(read.action, read.params)).json()).toMatchObject({ data: person });
    } finally {
      await rm(home, { recursive: true, force: true });
    }

    fetcher.mockResolvedValueOnce(Response.json({ notes: "x".repeat(appIntegrationReplyBytes(service, read.action)) }));
    const oversized = await app.request("/read-call", post(read));
    expect(oversized.status).toBe(502);
    expect(await oversized.json()).toEqual({ error: "Integration call failed" });

    fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await app.request(`/${direct.id}`, { method: "DELETE" })).status).toBe(200);
    expect(fetcher.mock.lastCall?.[0]).toBe("https://oauth2.googleapis.com/revoke");
    expect(await db.getConnectedService(direct.id)).toBeNull();
  } finally {
    await configured.close();
  }
});
