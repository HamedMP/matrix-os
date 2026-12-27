import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const authorize = "/intercom/oauth/authorize";
const callback = "/intercom/oauth/callback";
const expectedRedirectUri = origin + prefix + callback;
const api = "https://api.eu.intercom.io";
const contactsPage = { type: "list", data: [{ id: "contact_1" }], pages: { next: { starting_after: "next-cursor=" } } };
const conversationsPage = { type: "conversation.list", conversations: [{ id: "987" }], pages: { next: { starting_after: "next-conversation" } } };
const contact = { type: "contact", id: "contact_1", name: "Contact One" };
const conversation = { type: "conversation", id: "987", conversation_parts: { conversation_parts: [{ id: "part1", body: "Hello" }] } };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const user = async (label: string) => (await db.createUser({ clerkId: `user_intercom_${label}`, handle: label,
    displayName: label, email: `${label}@example.test`, containerId: label })).id;
  const owner = await user("owner");
  const other = await user("other");
  let actor = owner;
  let retired = false;
  let workspaceId = "eu_fixture";
  let region = "EU";
  let revoked = false;
  let failRevoke = false;
  const operations: Array<{ method: string; path: string; query: Record<string, string>; body: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const method = init?.method ?? "GET";
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    const headers = new Headers(init?.headers);
    if (url.pathname === "/auth/eagle/token") {
      expect(url.origin).toBe("https://api.intercom.io");
      expect(method).toBe("POST");
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
        code: "fixture-code=", client_id: "intercom-fixture", client_secret: "intercom-fixture-secret",
      });
      return Response.json({ token_type: "Bearer", token: "fixture-access", access_token: "fixture-access" });
    }
    expect(url.origin).toBe(api);
    expect(headers.get("authorization")).toBe("Bearer fixture-access");
    expect(headers.get("intercom-version")).toBe("2.14");
    if (url.pathname === "/me") {
      expect(method).toBe("GET");
      if (revoked) return new Response(null, { status: 401 });
      return Response.json({ type: "admin", id: "42", email: "OWNER@example.test", email_verified: true,
        app: { type: "app", id_code: workspaceId, name: "Europe workspace", region } });
    }
    if (url.pathname === "/auth/uninstall") {
      expect(method).toBe("POST");
      if (failRevoke) {
        failRevoke = false;
        return new Response(null, { status: 503 });
      }
      revoked = true;
      return new Response(null, { status: 204 });
    }
    operations.push({ method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      body: init?.body == null ? null : JSON.parse(String(init.body)) });
    if (url.pathname === "/contacts") return Response.json(method === "GET" ? contactsPage : contact);
    if (url.pathname === "/contacts/contact_1") return Response.json(contact);
    if (url.pathname === "/conversations") return Response.json(conversationsPage);
    expect(url.pathname).toBe("/conversations/987");
    return Response.json(conversation);
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({ db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    intercom: { clientId: "intercom-fixture", clientSecret: "intercom-fixture-secret", redirectUri: expectedRedirectUri,
      encryptionKey: Buffer.alloc(32, 43).toString("base64url") },
    isEnabled: async (_id, service) => service === "intercom",
    isLegacyRetired: async (id, service) => id === owner && service === "intercom" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    setWorkspace: (id: string) => { workspaceId = id; }, setRegion: (value: string) => { region = value; },
    failRevoke: () => { failRevoke = true; }, revoked: () => revoked,
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function chooseEurope(f: Awaited<ReturnType<typeof fixture>>, testOwner: string) {
  const started = await f.request("/connect", "POST", { service: "intercom", label: "Europe" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "intercom", origin)).toBe(true);
  const launchPath = launch.pathname.slice(prefix.length) + launch.search;
  if (testOwner === f.owner) {
    f.setActor(f.other);
    expect((await f.app.request(launchPath)).status).toBe(403);
    f.setActor(f.owner);
  }
  const page = await f.app.request(launchPath);
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toBe("no-store");
  const form = await page.text();
  expect(form).toContain("Data region");
  expect(form).toContain('value="AU"');
  const proof = form.match(/name="proof" value="([0-9a-f]{64})"/)?.[1];
  expect(proof).toBeTruthy();
  const state = launch.searchParams.get("state")!;
  const bind = (value: string, formProof = proof!) => f.app.request(authorize, { method: "POST",
    body: new URLSearchParams({ state, proof: formProof, region: value }) });
  expect((await bind("https://invalid.example.test")).status).toBe(400);
  expect((await bind("EU", "a".repeat(64))).status).toBe(403);
  const browser = await bind("EU");
  expect(browser.status).toBe(303);
  expect((await bind("AU")).status).toBe(403);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://app.eu.intercom.com/oauth");
  expect(Object.fromEntries(consent.searchParams)).toEqual({ client_id: "intercom-fixture", redirect_uri: expectedRedirectUri, state });
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(`${callback}?state=${state}&code=fixture-code%3D`, { headers });
  expect((await finish()).status).toBe(403);
  return { finish: () => finish({ cookie }) };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const { finish } = await chooseEurope(f, f.owner);
  expect((await finish()).status).toBe(200);
  expect((await finish()).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_intercom_"));
  expect(direct).toMatchObject({ service: "intercom", user_id: f.owner, account_label: "Europe", account_email: "owner@example.test" });
  return direct!;
}

it("runs the six existing Intercom actions on the selected regional grant with Pipedream absent", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const input = { service: "intercom", connectionId: direct.id, label: "Europe" };
    const binding = { service: "intercom", connectionId: direct.id, accountLabel: "Europe", expectedEmail: "owner@example.test" };
    const data = async (response: Response) => {
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    const read = (action: string, params = {}) => f.request("/read-call", "POST", { ...input, action, params });
    expect(await data(await f.request("/read-call", "POST", { ...input, action: "list_contacts", galleryImport: true,
      accountBinding: binding, params: { cursor: "next-cursor=", limit: 30 } }))).toEqual(contactsPage);
    expect(await data(await read("get_contact", { contactId: "contact_1" }))).toEqual(contact);
    expect(await data(await read("list_conversations"))).toEqual(conversationsPage);
    expect(await data(await read("get_conversation", { conversationId: "987" }))).toEqual(conversation);
    expect((await read("create_contact", { role: "lead", email: "contact@example.test" })).status).toBe(403);
    expect((await read("get_contact", { contactId: "../conversations" })).ok).toBe(false);
    f.setActor(f.other);
    expect((await read("list_contacts")).ok).toBe(false);
    f.setActor(f.owner);
    expect(await data(await f.request("/call", "POST", { ...input, action: "create_contact",
      params: { role: "lead", email: "contact@example.test" } }))).toEqual(contact);
    expect(await data(await f.request("/call", "POST", { ...input, action: "update_contact",
      params: { contactId: "contact_1", name: "New name" } }))).toEqual(contact);
    expect(f.operations).toEqual([
      { method: "GET", path: "/contacts", query: { per_page: "30", starting_after: "next-cursor=" }, body: null },
      { method: "GET", path: "/contacts/contact_1", query: {}, body: null },
      { method: "GET", path: "/conversations", query: { per_page: "25" }, body: null },
      { method: "GET", path: "/conversations/987", query: {}, body: null },
      { method: "POST", path: "/contacts", query: {}, body: { role: "lead", email: "contact@example.test" } },
      { method: "PUT", path: "/contacts/contact_1", query: {}, body: { name: "New name" } },
    ]);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    f.setWorkspace("another_workspace");
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "intercom", direct.id)).toMatchObject({ status: "expired" });
    const operationsBefore = f.operations.length;
    expect((await read("list_contacts")).ok).toBe(false);
    expect(f.operations).toHaveLength(operationsBefore);
    f.setWorkspace("eu_fixture");
    f.setRegion("US");
    const mismatch = await chooseEurope(f, f.owner);
    expect((await mismatch.finish()).ok).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "intercom", direct.id)).toMatchObject({ status: "expired" });
    f.setRegion("EU");
    const reconnected = await chooseEurope(f, f.owner);
    expect((await reconnected.finish()).status).toBe(200);
    expect((await f.db.listConnectedServices(f.owner))[0]).toMatchObject({ id: direct.id, status: "active" });
    f.setActor(f.other);
    const foreign = await chooseEurope(f, f.other);
    expect((await foreign.finish()).ok).toBe(false);
    expect(await f.db.listConnectedServices(f.other)).toEqual([]);
  } finally { await f.close(); }
});

it("keeps explicit retryable cleanup for a retired legacy grant and a Matrix grant", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const listAccounts = vi.fn().mockResolvedValue([{ id: "late-legacy-intercom", app: "intercom", email: "late@example.test" }]);
  const f = await fixture({ revokeAccount, createConnectToken, listAccounts, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "intercom", pipedreamAccountId: "fixture-legacy-intercom",
      accountLabel: "Europe", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    const synced = await f.request("/sync", "POST");
    expect(await synced.json()).toMatchObject({ synced: 0 });
    expect((await f.db.listConnectedServices(f.owner)).map(row => row.pipedream_account_id)).not.toContain("late-legacy-intercom");
    expect((await f.request("/read-call", "POST", { service: "intercom", action: "list_contacts", label: "Europe", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-intercom"], ["fixture-legacy-intercom"]]);
    f.failRevoke();
    expect((await f.request(`/${direct.id}`, "DELETE")).ok).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "intercom", direct.id)).toMatchObject({ revoking: true });
    expect((await f.request("/read-call", "POST", { service: "intercom", action: "list_contacts", label: "Europe", connectionId: direct.id })).ok).toBe(false);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revoked()).toBe(true);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "intercom", direct.id)).toBeNull();
  } finally { await f.close(); }
});
