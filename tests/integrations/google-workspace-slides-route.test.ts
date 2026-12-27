import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { hasCompletedIntegrationConnection, isGoogleWorkspaceAuthorizeUrl, nativeMobileTargetPolicy,
  parseAvailableIntegrations, parseConnectedIntegrations } from "@matrix-os/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createAppCapabilityRoutes } from "../../packages/gateway/src/app-capabilities/routes.js";
import { createBotIntegrationClient } from "../../packages/gateway/src/bots/integration-client.js";
import { registerCoreOwnerApprovalRoutes } from "../../packages/gateway/src/integrations/custom-mcp/core-owner-approval-routes.js";
import { CoreToolService, type CoreCaller } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const slidesApi = "https://slides.googleapis.com/v1/presentations";
const service = "google_slides";
const clientId = "321-slides.apps.googleusercontent.com";
const scope = "https://www.googleapis.com/auth/presentations";
const post = (body: Record<string, unknown> = {}) => ({ method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

it("connects Slides and dispatches all registered actions using the exact reconnected owner account", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_slides", handle: "slides-owner", displayName: "Slides owner",
    email: "slides-owner@example.test", containerId: "container_slides" })).id;
  const other = (await db.createUser({ clerkId: "user_other", handle: "slides-other", displayName: "Other owner",
    email: "other@example.test", containerId: "container_other" })).id;
  const legacy = await db.connectService({ userId: owner, service, pipedreamAccountId: "fixture_legacy_slides",
    accountLabel: "Work", scopes: [] });
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let enabled = false;
  let retired = false;
  let activeOwner = owner;
  const configured = await createConfiguredGoogleWorkspace({ db, googleDrive: { slidesClientId: clientId,
    slidesClientSecret: "slides-fixture-secret", redirectUri: origin + GOOGLE_WORKSPACE_CALLBACK,
    encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    isEnabled: async (uid, id) => enabled && uid === owner && id === service,
    isLegacyRetired: async (uid, id) => retired && uid === owner && id === service,
    admit: async (_uid, work) => work() });

  try {
    const dependencies = { db, webhookSecret: "", resolveUserId: async () => activeOwner, googleWorkspace: configured.runtime };
    const app = createIntegrationRoutes(dependencies);
    const previous = parseConnectedIntegrations(await (await app.request("/")).json());
    const redirectUri = nativeMobileTargetPolicy().integrationRedirectUri;
    const start = () => app.request("/connect", post({ service, label: "Work", redirectUri }));
    expect((await start()).status).toBe(503);
    enabled = true;
    const response = await start();
    expect(response.status).toBe(200);
    const launch = new URL((await response.json()).url);
    expect(isGoogleWorkspaceAuthorizeUrl(launch.href, service, origin)).toBe(true);
    expect(parseAvailableIntegrations(await (await app.request("/available")).json())).toContainEqual(
      expect.objectContaining({ id: service, logoUrl: "https://www.gstatic.com/images/branding/product/2x/slides_2020q4_48dp.png" }),
    );
    const authorize = launch.pathname.slice("/api/integrations".length) + launch.search;
    activeOwner = other;
    expect((await app.request(authorize)).status).toBe(403);
    activeOwner = owner;
    const browser = await app.request(authorize);
    expect(browser.status).toBe(302);
    const google = new URL(browser.headers.get("location")!);
    expect(google.searchParams.get("client_id")).toBe(clientId);
    expect(google.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", scope]);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "fixture-slides-access", refresh_token: "fixture-slides-refresh",
      expires_in: 3600, token_type: "Bearer", scope: `openid email ${scope}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-slides-owner", email: "slides@example.test", email_verified: true }));
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = `/google-workspace/oauth/callback${launch.search}&code=slides-fixture-code`;
    expect((await app.request(callback, { headers: { cookie } })).headers.get("location")).toBe(redirectUri);
    const direct = (await db.listConnectedServices(owner)).find(connection => connection.id !== legacy.id)!;
    expect(direct).toMatchObject({ account_label: "Work", account_email: "slides@example.test", service });
    const current = parseConnectedIntegrations(await (await app.request("/sync", post())).json());
    expect(hasCompletedIntegrationConnection(previous, service, current)).toBe(true);
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();

    const selection = { service, label: "Work", connectionId: direct.id };
    const presentationId = "presentation-123";
    const presentation = { presentationId, title: "Work review", slides: [{ objectId: "p" }] };
    const readPresentation = { ...selection, action: "get_presentation", params: { presentationId } };
    expect((await app.request("/read-call", post({ ...readPresentation, connectionId: undefined }))).status).toBe(409);
    activeOwner = other;
    expect((await app.request("/read-call", post(readPresentation))).ok).toBe(false);
    activeOwner = owner;
    expect((await app.request("/read-call", post({ ...readPresentation, params: { presentationId: "../other" } }))).status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(Response.json(presentation));
    expect(await (await app.request("/read-call", post(readPresentation))).json()).toMatchObject({ data: presentation });
    expect(fetcher.mock.calls[2]![0]).toBe(`${slidesApi}/${presentationId}`);
    expect(new Headers(fetcher.mock.calls[2]![1]?.headers).get("authorization")).toBe("Bearer fixture-slides-access");

    const connectedApps = createCoreConnectedApps({ db, googleWorkspace: configured.runtime });
    const tools = (await connectedApps.list(owner)).find(item => item.connectionId === direct.id)?.tools;
    expect(tools?.map(({ name, risk }) => ({ name, risk }))).toEqual([
      { name: "get_presentation", risk: "read" }, { name: "get_slide", risk: "read" },
      { name: "create_presentation", risk: "write" }, { name: "add_slide", risk: "write" },
      { name: "replace_slide_text", risk: "write" },
    ]);
    const page = { objectId: "p", pageElements: [] };
    const pageCall = { connectionId: direct.id, action: "get_slide", arguments: { presentationId, pageId: "p" },
      signal: new AbortController().signal };
    await expect(connectedApps.call({ ...pageCall, userId: other })).rejects.toMatchObject({ code: "forbidden" });
    fetcher.mockResolvedValueOnce(Response.json(page));
    await expect(connectedApps.call({ ...pageCall, userId: owner })).resolves.toEqual(page);
    expect(fetcher.mock.calls[3]![0]).toBe(`${slidesApi}/${presentationId}/pages/p`);

    // A new deck includes Google's layouts and masters even when its slides are empty.
    const blankDeck = { presentationId, title: "Work review", layouts: Array.from({ length: 12 }, (_, index) => ({
      objectId: `layout-${index}`, pageElements: Array.from({ length: 100 }, (_, element) => ({
        objectId: `placeholder-${index}-${element}`, shape: { shapeType: "TEXT_BOX", placeholder: { type: "BODY", index: element },
          text: { textElements: [{ textRun: { content: "Click to edit master text styles", style: { fontFamily: "Arial" } } }] } },
      })),
    })) };
    expect(Buffer.byteLength(JSON.stringify(blankDeck))).toBeGreaterThan(256 * 1024);
    const writes = [
      { action: "create_presentation", params: { title: "Work review" }, path: slidesApi,
        body: { title: "Work review" }, result: blankDeck },
      { action: "add_slide", params: { presentationId, slideId: "new_slide" }, path: `${slidesApi}/${presentationId}:batchUpdate`,
        body: { requests: [{ createSlide: { objectId: "new_slide", slideLayoutReference: { predefinedLayout: "BLANK" } } }] },
        result: { presentationId, replies: [{ createSlide: { objectId: "new_slide" } }] } },
      { action: "replace_slide_text", params: { presentationId, pageId: "p", findText: "Old *", replaceText: "" },
        path: `${slidesApi}/${presentationId}:batchUpdate`,
        body: { requests: [{ replaceAllText: { containsText: { text: "Old *", matchCase: true }, replaceText: "", pageObjectIds: ["p"] } }] },
        result: { presentationId, replies: [{ replaceAllText: { occurrencesChanged: 2 } }] } },
    ];
    const listServers = async () => [];
    const core = new CoreToolService({ apps: connectedApps, approvals: db,
      broker: { list: listServers, describe: vi.fn(), callSelectedTool: vi.fn() } });
    const coreService = (await core.listServices(owner)).find(entry => entry.serverId === direct.id)!;
    const caller: CoreCaller = { userId: owner, actorId: "user_slides", entryPoint: "external_mcp", externalClientId: "slides-client" };
    const approvals = new Hono();
    registerCoreOwnerApprovalRoutes(approvals, { store: db, listServers,
      serviceSlugs: ownerId => core.serviceSlugs(ownerId), requireUser: async () => activeOwner });
    for (const [index, { action, params, path, body, result }] of writes.entries()) {
      const request = { ...selection, action, params };
      expect((await app.request("/read-call", post(request))).status).toBe(403);
      expect(fetcher).toHaveBeenCalledTimes(4 + index);
      fetcher.mockResolvedValueOnce(Response.json(result));
      if (action === "replace_slide_text") {
        const { service: qualifiedService } = coreService;
        const write = { service: qualifiedService, tool: action, arguments: params };
        const pending = await core.callTool(caller, write);
        if (pending.status !== "pending_approval") throw new Error("Missing Slides approval");
        const approvalRoute = `/core/external-approvals/${pending.approvalId}`;
        activeOwner = other;
        expect((await approvals.request(approvalRoute, post({ decision: "approve" }))).status).toBe(409);
        activeOwner = owner;
        expect(await (await approvals.request(approvalRoute, post({ decision: "approve" }))).json()).toEqual({ status: "approved" });
        const approved = { ...write, approvalId: pending.approvalId };
        await expect(core.callTool(caller, { ...approved, arguments: { ...params, pageId: "different-page" } }))
          .rejects.toMatchObject({ code: "forbidden" });
        expect(fetcher).toHaveBeenCalledTimes(4 + index);
        await expect(core.callTool(caller, approved)).resolves.toMatchObject({
          status: "ok", text: expect.stringContaining('"occurrencesChanged": 2'),
        });
        await expect(core.callTool(caller, approved)).rejects.toMatchObject({ code: "forbidden" });
      } else {
        const response = await app.request("/call", post(request));
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ data: result });
      }
      expect(fetcher.mock.lastCall).toEqual([path, expect.objectContaining({ method: "POST", redirect: "error", body: JSON.stringify(body) })]);
    }

    fetcher.mockResolvedValueOnce(new Response("private provider error", { status: 429, headers: { "Retry-After": "17" } }));
    const throttled = await app.request("/read-call", post(readPresentation));
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("retry-after")).toBe("17");
    expect(await throttled.json()).toMatchObject({ retry_after: 17 });
    expect(fetcher).toHaveBeenCalledTimes(8);

    retired = true;
    const revokeAccount = vi.fn(async () => undefined);
    const listAccounts = vi.fn(async () => [{ id: "inflight_legacy", app: service }]);
    const proxyGet = vi.fn();
    const pipedream = { revokeAccount, listAccounts, proxyGet, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const withLegacy = createIntegrationRoutes({ ...dependencies, pipedream });
    expect((await withLegacy.request("/read-call", post({ ...readPresentation, connectionId: legacy.id }))).status).toBe(409);
    expect(await (await withLegacy.request("/sync", post())).json()).toMatchObject({ synced: 0 });
    expect(proxyGet).not.toHaveBeenCalled();
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledExactlyOnceWith("fixture_legacy_slides");
    expect((await db.getConnectedService(direct.id))?.status).toBe("active");

    const home = await mkdtemp(join(tmpdir(), "matrix-slides-app-"));
    try {
      await mkdir(join(home, "apps/slides-test"), { recursive: true });
      await mkdir(join(home, "system"));
      await writeFile(join(home, "apps/slides-test/matrix.json"), JSON.stringify({
        name: "Slides test", slug: "slides-test", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
        scope: "personal", listingTrust: "community",
      }));
      await writeFile(join(home, "system/app-capabilities.json"), JSON.stringify({
        apps: { "slides-test": { services: { [service]: ["get_presentation"] } } },
      }));
      const installedApp = createAppCapabilityRoutes({
        homePath: home, ownerIds: [owner], resolveOwner: () => owner, aiAllowed: async () => false,
        integrations: createBotIntegrationClient(async (_owner, request) => app.request(request.path, request.method === "POST"
          ? { ...post(request.body), signal: request.signal } : { signal: request.signal })),
      });
      const invoke = (action: string, params: Record<string, unknown>) => installedApp.request("/", post({
        app: "slides-test", input: { kind: "integrations.call", service, action, label: "Work", params },
      }));
      expect((await invoke("create_presentation", { title: "Denied" })).status).toBe(403);
      expect(fetcher).toHaveBeenCalledTimes(8);
      const largePresentation = { ...presentation, slides: Array.from({ length: 60 }, (_, index) => ({
        objectId: `slide-${index}`, pageElements: [{ objectId: `shape-${index}`, shape: {
          shapeType: "TEXT_BOX", text: { textElements: [{ textRun: { content: "Speaker notes for the review. ".repeat(150) } }] },
        } }],
      })) };
      fetcher.mockResolvedValueOnce(Response.json(largePresentation));
      const rendered = await invoke(readPresentation.action, readPresentation.params);
      expect(rendered.status).toBe(200);
      expect(await rendered.json()).toMatchObject({ data: largePresentation });
    } finally {
      await rm(home, { recursive: true, force: true });
    }

    fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await app.request(`/${direct.id}`, { method: "DELETE" })).status).toBe(200);
    expect(fetcher.mock.lastCall?.[0]).toBe("https://oauth2.googleapis.com/revoke");
    expect(await db.getConnectedService(direct.id)).toBeNull();
  } finally {
    await configured.close();
  }
});
