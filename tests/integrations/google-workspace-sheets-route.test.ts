import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { appIntegrationReplyBytes, hasCompletedIntegrationConnection, isGoogleWorkspaceAuthorizeUrl, nativeMobileTargetPolicy,
  parseAvailableIntegrations, parseConnectedIntegrations } from "@matrix-os/contracts";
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

const service = "google_sheets";
const origin = "https://matrix.example.test";
const clientId = "852-sheets.apps.googleusercontent.com";
const scope = "https://www.googleapis.com/auth/spreadsheets";
const api = "https://sheets.googleapis.com/v4/spreadsheets";
const spreadsheetId = "budget-2026";
const range = "'R&D / Q1'!B4:D5";
const sheetValues = { range, majorDimension: "ROWS", values: [["=1+1", "003", "€12"], ["2026-03-01", "FALSE", "4"]] };
const post = (body: Record<string, unknown> = {}) => ({ method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

it("uses a Matrix Sheets grant across Settings, reads, Core writes, and installed apps while retiring the exact legacy connection", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_sheets", handle: "sheets-owner", displayName: "Sheets owner",
    email: "owner@example.test", containerId: "container_sheets" })).id;
  const anotherOwner = (await db.createUser({ clerkId: "user_other", handle: "other-owner", displayName: "Other owner",
    email: "other@example.test", containerId: "container_other" })).id;
  const legacy = await db.connectService({ userId: owner, service, pipedreamAccountId: "fixture_legacy_sheets",
    accountLabel: "Work", accountEmail: "previous@example.test", scopes: [] });
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let enabled = false;
  let retired = false;
  let activeOwner = owner;
  const configured = await createConfiguredGoogleWorkspace({ db, googleDrive: { sheetsClientId: clientId,
    sheetsClientSecret: "sheets-fixture-secret", redirectUri: origin + GOOGLE_WORKSPACE_CALLBACK,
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
      fetcher.mockResolvedValueOnce(Response.json({ access_token: "fixture-sheets-access", refresh_token: "fixture-sheets-refresh",
        expires_in: 3600, token_type: "Bearer", scope: `openid email ${scope}` }));
      fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-sheets-owner", email: "sheets@example.test", email_verified: true }));
      const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
      const callback = await app.request(`/google-workspace/oauth/callback${launch.search}&code=sheets-fixture-code`, { headers: { cookie } });
      expect(callback.headers.get("location")).toBe(redirectUri);
    };
    await connect();
    const direct = (await db.listConnectedServices(owner)).find(connection => connection.id !== legacy.id)!;
    expect(direct).toMatchObject({ account_label: "Work", account_email: "sheets@example.test", service });
    await connect();
    expect((await db.listConnectedServices(owner)).map(connection => connection.id).sort()).toEqual([legacy.id, direct.id].sort());
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    const current = parseConnectedIntegrations(await (await app.request("/sync", post())).json());
    expect(hasCompletedIntegrationConnection(previous, service, current)).toBe(true);
    expect(parseAvailableIntegrations(await (await app.request("/available")).json())).toContainEqual(
      expect.objectContaining({ id: service, logoUrl: "https://www.gstatic.com/images/branding/product/2x/sheets_2020q4_48dp.png" }),
    );
    fetcher.mockClear();

    const selection = { service, label: "Work", connectionId: direct.id };
    const metadata = { ...selection, action: "get_spreadsheet", params: { spreadsheetId } };
    const read = { ...selection, action: "get_values", params: { spreadsheetId, range } };
    activeOwner = anotherOwner;
    expect((await app.request("/read-call", post(read))).ok).toBe(false);
    activeOwner = owner;
    expect((await app.request("/read-call", post({ ...read, connectionId: undefined }))).status).toBe(409);
    for (const invalidRange of ["A:A", "Data!A1:Z5000"]) {
      expect((await app.request("/read-call", post({ ...read, params: { spreadsheetId, range: invalidRange } }))).status).toBe(400);
    }
    expect(fetcher).not.toHaveBeenCalled();

    const spreadsheet = { spreadsheetId, properties: { title: "Budget" }, sheets: [{ properties: { title: "R&D / Q1" } }] };
    fetcher.mockResolvedValueOnce(Response.json(spreadsheet));
    expect(await (await app.request("/read-call", post(metadata))).json()).toMatchObject({ data: spreadsheet });
    const [metadataUrl, metadataRequest] = fetcher.mock.lastCall!;
    expect(`${new URL(String(metadataUrl)).origin}${new URL(String(metadataUrl)).pathname}`).toBe(`${api}/${spreadsheetId}`);
    expect(Object.fromEntries(new URL(String(metadataUrl)).searchParams)).toEqual({ includeGridData: "false",
      fields: "spreadsheetId,spreadsheetUrl,properties,sheets.properties" });
    expect(new Headers(metadataRequest?.headers).get("authorization")).toBe("Bearer fixture-sheets-access");
    fetcher.mockResolvedValueOnce(Response.json(sheetValues));
    expect(await (await app.request("/read-call", post(read))).json()).toMatchObject({ data: sheetValues });
    const valueUrl = new URL(String(fetcher.mock.lastCall![0]));
    expect(valueUrl.pathname).toBe(`/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`);
    expect(Object.fromEntries(valueUrl.searchParams)).toEqual({ majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });

    const writes = [
      { action: "update_values", params: { spreadsheetId, range, values: [["=1+1", "003", false], [0, null, "2026-03-01"]] },
        path: `/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, method: "PUT", result: { updatedCells: 5 } },
      { action: "append_values", params: { spreadsheetId, range, values: [["+1", "@literal", "-001"]] },
        path: `/${spreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        method: "POST", result: { updates: { updatedCells: 3 } } },
      { action: "create_spreadsheet", params: { title: "New budget" }, path: "", method: "POST", result: { spreadsheetId: "new-budget" } },
      { action: "add_sheet", params: { spreadsheetId, title: "Forecast" }, path: `/${spreadsheetId}:batchUpdate`, method: "POST",
        result: { replies: [{ addSheet: { properties: { sheetId: 7, title: "Forecast" } } }] } },
    ];
    const connectedApps = createCoreConnectedApps({ db, googleWorkspace: configured.runtime });
    expect(await connectedApps.list(owner)).toMatchObject([{ connectionId: direct.id, serviceId: service, tools: [
      { name: metadata.action, risk: "read" }, { name: read.action, risk: "read" }, ...writes.map(({ action }) => ({ name: action, risk: "write" })),
    ] }]);
    const listServers = async () => [];
    const core = new CoreToolService({ apps: connectedApps, approvals: db,
      broker: { list: listServers, describe: vi.fn(), callSelectedTool: vi.fn() } });
    const coreService = (await core.listServices(owner)).find(entry => entry.serverId === direct.id)!;
    const coreCaller: CoreCaller = { userId: owner, actorId: "user_sheets", entryPoint: "external_mcp", externalClientId: "sheets-client" };
    const approvals = new Hono();
    registerCoreOwnerApprovalRoutes(approvals, { store: db, listServers,
      serviceSlugs: ownerId => core.serviceSlugs(ownerId), requireUser: async () => activeOwner });
    for (const { action, params, path, method, result } of writes) {
      expect((await app.request("/read-call", post({ ...selection, action, params }))).status).toBe(403);
      fetcher.mockResolvedValueOnce(Response.json(result));
      const body = params.values ? { range, majorDimension: "ROWS", values: params.values }
        : action === "create_spreadsheet" ? { properties: { title: "New budget" } }
          : { requests: [{ addSheet: { properties: { title: "Forecast" } } }] };
      if (action === "add_sheet") {
        const write = { service: coreService.service, tool: action, arguments: params };
        const pending = await core.callTool(coreCaller, write);
        expect(pending.status).toBe("pending_approval");
        if (pending.status !== "pending_approval") throw new Error("Missing Sheets approval");
        const approvalRoute = `/core/external-approvals/${pending.approvalId}`;
        activeOwner = anotherOwner;
        expect((await approvals.request(approvalRoute, post({ decision: "approve" }))).status).toBe(409);
        activeOwner = owner;
        expect(await (await approvals.request(approvalRoute, post({ decision: "approve" }))).json()).toEqual({ status: "approved" });
        const approved = { ...write, approvalId: pending.approvalId };
        await expect(core.callTool(coreCaller, { ...approved, arguments: { spreadsheetId, title: "Changed title" } }))
          .rejects.toMatchObject({ code: "forbidden" });
        expect(fetcher).toHaveBeenCalledTimes(5);
        await expect(core.callTool(coreCaller, approved)).resolves.toMatchObject({ status: "ok", text: expect.stringContaining("Forecast") });
        await expect(core.callTool(coreCaller, approved)).rejects.toMatchObject({ code: "forbidden" });
      } else {
        expect(await (await app.request("/call", post({ ...selection, action, params }))).json()).toMatchObject({ data: result });
      }
      expect(fetcher.mock.lastCall).toEqual([`${api}${path}`, expect.objectContaining({ method, redirect: "error", body: JSON.stringify(body) })]);
    }
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect((await app.request("/call", post({ ...selection, action: "update_values", params: { spreadsheetId, range: "A1", values: [[1, 2]] } }))).status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(6);

    const revokeAccount = vi.fn(async () => undefined);
    const proxyGet = vi.fn(async () => sheetValues);
    const proxyPost = vi.fn(async () => spreadsheet);
    const listAccounts = vi.fn(async () => [{ id: "late_legacy", app: service }]);
    const pipedream = { revokeAccount, proxyGet, proxyPost, listAccounts, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const withLegacy = createIntegrationRoutes({ ...dependencies, pipedream });
    const create = { ...selection, action: "create_spreadsheet", params: { title: "New budget" } };
    // A rollout gate must never transfer a saved label to a different Google account.
    const callsBefore = fetcher.mock.calls.length;
    await fetcher.withImplementation(async (_, init) => Response.json(init?.method === "POST" ? spreadsheet : sheetValues), async () => {
      for (const phase of ["rollback", "retirement"]) {
        enabled = phase === "retirement";
        retired = enabled;
        const readByLabel = await withLegacy.request("/read-call", post({ ...read, connectionId: undefined }));
        const write = await withLegacy.request("/call", post({ ...create, connectionId: undefined }));
        expect([readByLabel.status, write.status], phase).toEqual([409, 409]);
        for (const response of [readByLabel, write]) {
          expect(await response.json()).toEqual({ error: "Integration account label is ambiguous" });
        }
      }
    });
    expect(fetcher).toHaveBeenCalledTimes(callsBefore);
    expect(proxyPost).not.toHaveBeenCalled();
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
    expect(revokeAccount).toHaveBeenCalledExactlyOnceWith("fixture_legacy_sheets");
    expect((await db.getConnectedService(direct.id))?.status).toBe("active");

    const home = await mkdtemp(join(tmpdir(), "matrix-sheets-app-"));
    try {
      await mkdir(join(home, "apps/sheets-test"), { recursive: true });
      await mkdir(join(home, "system"));
      await writeFile(join(home, "apps/sheets-test/matrix.json"), JSON.stringify({
        name: "Sheets test", slug: "sheets-test", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
        scope: "personal", listingTrust: "community",
      }));
      await writeFile(join(home, "system/app-capabilities.json"), JSON.stringify({
        apps: { "sheets-test": { services: { [service]: [read.action] } } },
      }));
      const installedApp = createAppCapabilityRoutes({
        homePath: home, ownerIds: [owner], resolveOwner: () => owner, aiAllowed: async () => false,
        integrations: createBotIntegrationClient(async (_owner, request) => app.request(request.path, request.method === "POST"
          ? { ...post(request.body), signal: request.signal } : { signal: request.signal })),
      });
      const invoke = (action: string, params: Record<string, unknown>) => installedApp.request("/", post({
        app: "sheets-test", input: { kind: "integrations.call", service, action, label: "Work", params },
      }));
      expect((await invoke("create_spreadsheet", { title: "Denied" })).status).toBe(403);
      expect(fetcher).toHaveBeenCalledTimes(6);
      fetcher.mockResolvedValueOnce(Response.json(sheetValues));
      expect(await (await invoke(read.action, read.params)).json()).toMatchObject({ data: sheetValues });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
    const oversizedCell = "x".repeat(appIntegrationReplyBytes(service, read.action));
    fetcher.mockResolvedValueOnce(Response.json({ ...sheetValues, values: [[oversizedCell]] }));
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
