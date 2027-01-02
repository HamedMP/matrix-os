import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasCompletedIntegrationConnection, isGoogleWorkspaceAuthorizeUrl, nativeMobileTargetPolicy,
  parseAvailableIntegrations, parseConnectedIntegrations } from "@matrix-os/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createAppCapabilityRoutes } from "../../packages/gateway/src/app-capabilities/routes.js";
import { createBotIntegrationClient } from "../../packages/gateway/src/bots/integration-client.js";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const clientId = "789-docs.apps.googleusercontent.com";
const docsScope = "https://www.googleapis.com/auth/documents";
const post = (body: Record<string, unknown> = {}) => ({ method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

it("connects an owner to Docs and uses the selected account for all three registered actions", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_docs", handle: "docs-owner", displayName: "Docs owner",
    email: "docs-owner@example.test", containerId: "container_docs" })).id;
  const other = (await db.createUser({ clerkId: "user_other", handle: "docs-other", displayName: "Other owner",
    email: "other@example.test", containerId: "container_other" })).id;
  const legacy = await db.connectService({ userId: owner, service: "google_docs", pipedreamAccountId: "fixture_legacy_docs",
    accountLabel: "Work", accountEmail: "previous@example.test", scopes: [] });
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let enabled = false;
  let retired = false;
  let activeOwner = owner;
  const configured = await createConfiguredGoogleWorkspace({ db, googleDrive: { docsClientId: clientId,
    docsClientSecret: "docs-fixture-secret", redirectUri: origin + GOOGLE_WORKSPACE_CALLBACK,
    encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    isEnabled: async (uid, service) => enabled && uid === owner && service === "google_docs",
    isLegacyRetired: async (uid, service) => retired && uid === owner && service === "google_docs",
    admit: async (_uid, work) => work() });

  try {
    const dependencies = { db, webhookSecret: "", resolveUserId: async () => activeOwner, googleWorkspace: configured.runtime };
    const app = createIntegrationRoutes(dependencies);
    const previous = parseConnectedIntegrations(await (await app.request("/")).json());
    const redirectUri = nativeMobileTargetPolicy().integrationRedirectUri;
    const start = () => app.request("/connect", post({ service: "google_docs", label: "Work", redirectUri }));
    expect((await start()).status).toBe(503);
    enabled = true;
    const response = await start();
    expect(response.status).toBe(200);
    const launch = new URL((await response.json()).url);
    expect(parseAvailableIntegrations(await (await app.request("/available")).json())).toContainEqual(
      expect.objectContaining({ id: "google_docs", logoUrl: "https://www.gstatic.com/images/branding/product/2x/docs_2020q4_48dp.png" }),
    );
    expect(isGoogleWorkspaceAuthorizeUrl(launch.href, "google_docs", origin)).toBe(true);
    const authorize = launch.pathname.slice("/api/integrations".length) + launch.search;
    activeOwner = other;
    expect((await app.request(authorize)).status).toBe(403);
    activeOwner = owner;
    const browser = await app.request(authorize);
    expect(browser.status).toBe(302);
    const google = new URL(browser.headers.get("location")!);
    expect(google.searchParams.get("client_id")).toBe(clientId);
    expect(google.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", docsScope]);

    fetcher.mockResolvedValueOnce(Response.json({ access_token: "fixture-docs-access", refresh_token: "fixture-docs-refresh",
      expires_in: 3600, token_type: "Bearer", scope: `openid email ${docsScope}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-docs-owner", email: "docs@example.test", email_verified: true }));
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = `/google-workspace/oauth/callback${launch.search}&code=docs-fixture-code`;
    expect((await app.request(callback)).status).toBe(403);
    expect((await app.request(callback, { headers: { cookie } })).headers.get("location")).toBe(redirectUri);
    const direct = (await db.listConnectedServices(owner)).find(connection => connection.id !== legacy.id)!;
    expect(direct).toMatchObject({ account_label: "Work", account_email: "docs@example.test", service: "google_docs" });
    const current = parseConnectedIntegrations(await (await app.request("/sync", post())).json());
    expect(hasCompletedIntegrationConnection(previous, "google_docs", current)).toBe(true);
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();

    const document = { documentId: "resource-id", title: "Work notes", body: { content: [{ endIndex: 1 }] } };
    const selection = { service: "google_docs", label: "Work", connectionId: direct.id };
    const read = { ...selection, action: "get_document", params: { documentId: document.documentId } };
    activeOwner = other;
    expect((await app.request("/read-call", post(read))).ok).toBe(false);
    activeOwner = owner;
    expect((await app.request("/read-call", post({ ...read, connectionId: undefined }))).status).toBe(409);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(Response.json(document));
    expect(await (await app.request("/read-call", post(read))).json()).toMatchObject({ data: document });
    expect(fetcher.mock.calls[2]![0]).toBe("https://docs.googleapis.com/v1/documents/resource-id");
    expect(new Headers(fetcher.mock.calls[2]![1]?.headers).get("authorization")).toBe("Bearer fixture-docs-access");

    const create = { ...selection, action: "create_document", params: { title: "Work notes" } };
    const requests = [{ insertText: { location: { index: 1 }, text: "Hello" } }];
    const batch = { ...selection, action: "batch_update_document", params: { documentId: document.documentId, requests } };
    for (const action of [create, batch]) expect((await app.request("/read-call", post(action))).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const created = { documentId: "new-doc-id", title: "Work notes" };
    fetcher.mockResolvedValueOnce(Response.json(created));
    expect(await (await app.request("/call", post(create))).json()).toMatchObject({ data: created });
    expect(fetcher.mock.calls[3]!).toEqual(["https://docs.googleapis.com/v1/documents",
      expect.objectContaining({ method: "POST", body: JSON.stringify(create.params), redirect: "error" })]);

    const core = createCoreConnectedApps({ db, googleWorkspace: configured.runtime });
    expect(await core.list(owner)).toMatchObject([{ connectionId: direct.id, serviceId: "google_docs", tools: [
      { name: "get_document", risk: "read" }, { name: "create_document", risk: "write" },
      { name: "batch_update_document", risk: "write" },
    ] }]);
    const coreBatch = { connectionId: direct.id, action: batch.action, arguments: batch.params, signal: new AbortController().signal };
    await expect(core.call({ ...coreBatch, userId: other })).rejects.toMatchObject({ code: "forbidden" });
    const result = { documentId: "resource-id", replies: [{}], writeControl: { requiredRevisionId: "next-revision" } };
    fetcher.mockResolvedValueOnce(Response.json(result));
    await expect(core.call({ ...coreBatch, userId: owner })).resolves.toEqual(result);
    expect(fetcher.mock.calls[4]!).toEqual(["https://docs.googleapis.com/v1/documents/resource-id:batchUpdate",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ requests }), redirect: "error" })]);

    const revokeAccount = vi.fn(async () => undefined);
    const listAccounts = vi.fn(async () => [{ id: "inflight_legacy", app: "google_docs" }]);
    const proxyGet = vi.fn(async () => document);
    const proxyPost = vi.fn(async () => created);
    const pipedream = { revokeAccount, listAccounts, proxyGet, proxyPost, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const withLegacy = createIntegrationRoutes({ ...dependencies, pipedream });
    // A rollout gate must never transfer a saved label to a different Google account.
    const callsBefore = fetcher.mock.calls.length;
    await fetcher.withImplementation(async (_, init) => Response.json(init?.method === "POST" ? created : document), async () => {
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
    expect(await (await withLegacy.request("/sync", post())).json()).toMatchObject({ synced: 0 });
    expect(proxyGet).not.toHaveBeenCalled();
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledExactlyOnceWith("fixture_legacy_docs");
    expect((await db.getConnectedService(direct.id))?.status).toBe("active");

    const home = await mkdtemp(join(tmpdir(), "matrix-docs-app-"));
    try {
      await mkdir(join(home, "apps/docs-test"), { recursive: true });
      await mkdir(join(home, "system"));
      await writeFile(join(home, "apps/docs-test/matrix.json"), JSON.stringify({
        name: "Docs test", slug: "docs-test", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
        scope: "personal", listingTrust: "community",
      }));
      await writeFile(join(home, "system/app-capabilities.json"), JSON.stringify({
        apps: { "docs-test": { services: { google_docs: ["get_document"] } } },
      }));
      const installedApp = createAppCapabilityRoutes({
        homePath: home, ownerIds: [owner], resolveOwner: () => owner, aiAllowed: async () => false,
        integrations: createBotIntegrationClient(async (_owner, request) => app.request(request.path, request.method === "POST"
          ? { ...post(request.body), signal: request.signal } : { signal: request.signal })),
      });
      const invoke = (action: string, params: Record<string, unknown>) => installedApp.request("/", post({
        app: "docs-test", input: { kind: "integrations.call", service: "google_docs", action, label: "Work", params },
      }));
      expect((await invoke(create.action, create.params)).status).toBe(403);
      expect(fetcher).toHaveBeenCalledTimes(5);
      fetcher.mockResolvedValueOnce(Response.json(document));
      expect(await (await invoke(read.action, read.params)).json()).toMatchObject({ data: document });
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
