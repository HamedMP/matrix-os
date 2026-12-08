import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppCapabilityRoutes } from "../../../packages/gateway/src/app-capabilities/routes.js";
import { createGmailAppGrantRoutes, GMAIL_APP_GRANT_PATH } from "../../../packages/gateway/src/app-capabilities/gmail-grant-routes.js";
import { createBotIntegrationClient, createPlatformIntegrationTransport } from "../../../packages/gateway/src/bots/integration-client.js";
import { createGoogleCollectionAdmissionForPlatform } from "../../../packages/gateway/src/google-data/register-collection-admission.js";
import { createNativeGmailRuntime } from "../../../packages/gateway/src/integrations/native-gmail/runtime.js";
import { createPipedreamClient } from "../../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../../packages/gateway/src/integrations/routes.js";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { delegatedIntegrationHeaders } from "../../../packages/gateway/src/integrations/delegated-identity.js";
import { requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { insertUserMachine } from "../../../packages/platform/src/db.js";
import { createPlatformGoogleCollectionAdmission } from "../../../packages/platform/src/google-collection-admission.js";
import { createGmailAppGrantCheck } from "../../../packages/platform/src/gmail-app-grant.js";
import { routeDigest } from "../../../packages/gateway/src/google-data/profiles.js";
import { createGmailOwnerSessionVerifier, registerInternalIntegrationRoutes } from "../../../packages/platform/src/internal-integration-route-registration.js";
import { buildPlatformVerificationToken } from "../../../packages/platform/src/platform-token.js";
import { issueSyncJwt } from "../../../packages/platform/src/sync-jwt.js";
import { createTestIntegrationDb } from "../../integrations/native-integration-db-test-helper.js";
import { createTestPlatformDb } from "../../platform/native-platform-db-test-helper.js";
import { consentInput, profileInput } from "../google-data/fixtures.js";

const ownerId = "user_mailowner";
const otherId = "user_otherowner";
const handle = "mail-owner";
const secret = "synthetic-platform-fixture-secret";
const machineToken = buildPlatformVerificationToken(handle, secret);
const baseUrl = `https://platform.invalid/internal/containers/${handle}/integrations`;
const bridgePath = "/api/bridge/capabilities";
const purposeId = "gmail-app:mail";
const gmailEndpoint = "https://gmail.googleapis.com/";
const textKinds = ["gmail-metadata", "gmail-content", "google-derived-context"];
const threadParams = { threadId: "thread1" };
const threads = { threads: [{ id: "thread1" }] };
const draftParams = { subject: "Re: Mail", bodyText: "Hi", bodyHtml: "<p>Hi</p>" };
const mailActions = ["list_threads_query", "get_thread", "delete_draft", "create_html_draft",
  "send_draft", "update_draft", "create_reply_draft", "batch_modify"];
const gmailClientId = "fixture.gmail-client.apps.googleusercontent.com";
const runtimeAddress = "192.0.2.10";
const draftWithAttachment = { id: "draft1", message: { id: "message2", payload: { parts: [{ filename: "fixture.txt",
  mimeType: "text/plain", body: { size: 7, attachmentId: "attachment1" } }] } } };
let homePath: string;
let db: Awaited<ReturnType<typeof createTestIntegrationDb>>["db"];
let platformDb: Awaited<ReturnType<typeof createTestPlatformDb>>["db"];

async function setGrant(services: Record<string, string[]>) {
  await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { mail: { services } } }));
}

beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), "gmail-app-admission-"));
  await mkdir(join(homePath, "apps/mail"), { recursive: true });
  await mkdir(join(homePath, "system"));
  await writeFile(join(homePath, "apps/mail/matrix.json"), JSON.stringify({
    name: "Mail", slug: "mail", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0",
    scope: "personal", listingTrust: "first_party",
  }));
  await setGrant({ gmail: mailActions });
  ({ db } = await createTestIntegrationDb());
  ({ db: platformDb } = await createTestPlatformDb());
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(homePath, { recursive: true, force: true });
});

async function fixture(options: {
  accountOwner?: string;
  attachments?: boolean;
  consent?: boolean;
  consentAttachments?: boolean;
  purpose?: string;
  legacy?: boolean;
  activeClientId?: string;
} = {}) {
  const createUser = (id: string, userHandle: string) => db.ensureUser({
    clerkId: id, handle: userHandle, displayName: userHandle, email: `${userHandle}@example.test`,
    containerId: userHandle, pipedreamExternalId: userHandle,
  });
  const owner = await createUser(ownerId, handle);
  const other = await createUser(otherId, "other-owner");
  await insertUserMachine(platformDb, { machineId: randomUUID(), handle, clerkUserId: ownerId, status: "running",
    substrate: "vps", publicIPv4: runtimeAddress, provisionedAt: new Date().toISOString() });
  const accountOwner = options.accountOwner === otherId ? other : owner;
  const account = await db.connectService({ userId: accountOwner.id, service: "gmail",
    pipedreamAccountId: options.legacy ? "apn_fixture" : `gmail_${randomUUID()}`,
    accountLabel: "Inbox", accountEmail: accountOwner.email, scopes: [] });
  const data = db.googleData!;
  const now = Date.now();
  const dataKinds = options.attachments === false ? textKinds : [...textKinds, "gmail-attachments"];
  const profile = await data.repository.reviewProfile({
    ...profileInput({
      providerId: "gmail", providerAccountId: "matrix-native-gmail", credentialKind: "harness_profile",
      endpoint: gmailEndpoint, harnessId: "matrix-app-capabilities",
      harnessRevision: "1", credentialGeneration: "oauth-client",
      credentialFingerprint: createHash("sha256").update(gmailClientId).digest("hex"),
      recipientChain: [{ recipientId: "gmail", accountId: "matrix-native-gmail", endpoint: gmailEndpoint }],
    }),
    ownerId: accountOwner.clerk_id, purposeId: options.purpose ?? purposeId, allowedModels: ["none"], dataKinds,
    evidence: { ...profileInput().evidence, reviewedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString() },
    disclosure: { revision: 1, recipients: [{ recipientId: "gmail", name: "Gmail", role: "Mailbox provider" }], purpose: "Display and manage mail in Matrix OS" },
  }, 0);
  const consent = options.consent === false ? undefined : await data.repository.recordConsent(consentInput(profile.id, {
    ownerId: accountOwner.clerk_id, googleAccountId: account.id, purposeId: profile.input.purposeId,
    expiresAt: new Date(now + 1_800_000).toISOString(), dataKinds: options.consentAttachments === false ? textKinds : dataKinds,
  }), 0);

  const consume = vi.spyOn(data.requestLedger, "consume");
  const revalidate = vi.spyOn(data.authority, "revalidate");
  const fetchGmail = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
    init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(threads));
  const fetchLegacyGmail = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(threads));
  const gateway = new Hono();
  gateway.use("*", authMiddleware(machineToken));
  gateway.route("/", createGmailAppGrantRoutes({ homePath, ownerIds: [ownerId], machineToken }));
  const fetchGrant = vi.fn((url: string, init?: RequestInit) => Promise.resolve(gateway.request(url, init)));
  vi.stubGlobal("fetch", ((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === `https://${runtimeAddress}` && url.pathname === GMAIL_APP_GRANT_PATH) {
      return fetchGrant(url.href, init);
    }
    if (url.origin === "https://gmail.googleapis.com") return fetchGmail(input, init);
    if (url.origin !== "https://api.pipedream.com") throw new Error("Unexpected outbound request");
    if (url.pathname === "/v1/oauth/token") return Promise.resolve(Response.json({ access_token: "synthetic-pipedream-token", token_type: "Bearer", expires_in: 3600 }));
    if (url.pathname === "/v1/connect/apps") return Promise.resolve(Response.json({ data: [], page_info: {} }));
    if (url.pathname.startsWith("/v1/connect/test-project/proxy/")) return fetchLegacyGmail(input, init);
    throw new Error("Unexpected Pipedream request");
  }) satisfies typeof fetch);
  const legacy = await createPipedreamClient({ clientId: "fixture", clientSecret: "fixture", projectId: "test-project" });
  const runtime = createNativeGmailRuntime({ db, legacy, env: {
    GMAIL_OAUTH_ENABLED: "true", GMAIL_OAUTH_INTERNAL_CLERK_IDS: ownerId,
    GMAIL_OAUTH_CLIENT_ID: options.activeClientId ?? gmailClientId, GMAIL_OAUTH_CLIENT_SECRET: "synthetic-oauth",
    GMAIL_OAUTH_CALLBACK_URL: "https://platform.invalid/api/integrations/gmail/oauth/callback",
    GMAIL_CREDENTIAL_ENCRYPTION_KEY: "12".repeat(32),
  } });
  const token = vi.spyOn(runtime.oauth!, "token").mockResolvedValue("synthetic-google-token");
  const pipedream = runtime.client;
  const googleCollection = createPlatformGoogleCollectionAdmission({ integrationDb: db, platformSecret: secret,
    gmailConfig: runtime.collectionConfig,
    checkAppGrant: createGmailAppGrantCheck({ db: platformDb, platformSecret: secret, getSubstrates: () => undefined }),
    createAdmission: createGoogleCollectionAdmissionForPlatform });
  const admit = vi.spyOn(googleCollection, "admit");
  const platform = new Hono();
  const verifyOwner = createGmailOwnerSessionVerifier(undefined, secret);
  const ownerSession = await issueSyncJwt({ secret, clerkUserId: ownerId, handle,
    sessionProvenance: "clerk-browser", gatewayUrl: "https://gateway.invalid" });
  platform.route("/api/integrations", createIntegrationRoutes({ db, pipedream, webhookSecret: "synthetic",
    resolveUserId: async c => await verifyOwner({ ownerId, handle, authorization: c.req.header("authorization") }) ? owner.id : null }));
  registerInternalIntegrationRoutes(platform, { db: platformDb, platformSecret: secret,
    internalIntegrationRoutes: createIntegrationRoutes({ db, pipedream, googleCollection, webhookSecret: "synthetic",
      resolveUserId: async c => (await db.getUserByClerkId(c.get("internalContainerClerkUserId")))?.id ?? null }) });
  const transport = createPlatformIntegrationTransport({ baseUrl, machineToken,
    fetchImpl: (url, init) => {
      const headers = new Headers(init?.headers);
      // Undici would populate this on the wire. The two real Hono limiters use it.
      if (typeof init?.body === "string") headers.set("content-length", String(Buffer.byteLength(init.body)));
      return Promise.resolve(platform.fetch(new Request(url, { ...init, headers })));
    } });
  const client = createBotIntegrationClient(transport);
  gateway.route(bridgePath, createAppCapabilityRoutes({ homePath, ownerIds: [ownerId],
    resolveOwner: c => requireRequestPrincipal(c).userId, integrations: client, aiAllowed: async () => false }));
  const call = (action: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    gateway.request(bridgePath, { method: "POST", headers: { "content-type": "application/json",
      authorization: `Bearer ${machineToken}`, ...delegatedIntegrationHeaders(ownerId, machineToken) },
      body: JSON.stringify({ app: "mail", input: { kind: "integrations.call", service: "gmail", action, params, label: "Inbox", ...extra } }) });
  const chatSendDraft = () => client.call(ownerId, { service: "gmail", action: "send_draft", label: "Inbox",
    connectionId: account.id, params: { draftId: "draft1" }, read: false, processingClaim: {
      ownerId, googleAccountId: account.id, runId: "run-fixture", runtimeHandle: `runtime_${"a".repeat(32)}`,
      executionGeneration: "1", purposeId: profile.input.purposeId, profileId: profile.id, profileRevision: profile.revision,
      routeDigest: routeDigest({ ...profile.input.binding, model: "none" }), consentId: consent!.id,
      consentRevision: consent!.revision, policyExpiresAt: consent!.input.expiresAt, collectionExpiresAt: new Date(now + 60_000).toISOString(),
    } });
  return { call, fetchGmail, fetchLegacyGmail, token, admit, consume, revalidate, transport, account, platform,
    ownerSession: ownerSession.token, gateway, fetchGrant, pipedream, chatSendDraft,
    revoke: () => data.repository.revokeAccount(ownerId, account.id) };
}

describe("native Gmail through the app capability route", () => {
  it.each([
    ["list_threads_query", { labelIds: ["INBOX"] }, "/read-call", "GET"],
    ["delete_draft", { draftId: "draft1" }, "/call", "DELETE"],
  ])("admits %s once and checks the lease before sending and after completion", async (action, params, path, method) => {
    const f = await fixture({ consentAttachments: false });
    const response = await f.call(action, params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ service: "gmail", action, ...(method === "GET" ? { data: threads } : {}) });
    expect(f.admit).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ id: f.account.id }), path);
    expect(f.consume).toHaveBeenCalledOnce();
    expect(f.fetchGmail).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ method }));
    expect(f.revalidate).toHaveBeenCalledTimes(3);
    expect(f.revalidate.mock.calls[0]?.[0]).toMatchObject({ ownerId, googleAccountId: f.account.id, dataKinds: textKinds });
    const providerSend = f.fetchGmail.mock.invocationCallOrder[0]!;
    expect(f.revalidate.mock.invocationCallOrder[1]).toBeLessThan(providerSend);
    expect(f.revalidate.mock.invocationCallOrder[2]).toBeGreaterThan(providerSend);
  });

  it("refuses an app grant without Gmail before admission", async () => {
    const f = await fixture();
    await setGrant({});
    expect((await f.call("list_threads_query")).status).toBe(403);
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("cannot select a label belonging to a different owner or override the host identity", async () => {
    const f = await fixture({ accountOwner: otherId });
    expect((await f.call("list_threads_query")).status).toBe(404);
    for (const extra of [{ app: "another-app" }, { connectionId: f.account.id }, { ownerId: otherId }]) {
      expect((await f.call("list_threads_query", {}, extra)).status).toBe(400);
    }
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it.each([
    ["get_thread", threadParams],
    ["create_html_draft", { to: [{ address: "recipient@example.test" }], subject: "Draft", bodyText: "Hi", bodyHtml: "<p>Hi</p>" }],
  ])("refuses %s under a consent profile without attachment kinds", async (action, params) => {
    const f = await fixture({ attachments: false });
    const response = await f.call(action, params);
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(f.admit).toHaveBeenCalledOnce();
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("admits a full thread when owner consent covers attachments", async () => {
    const f = await fixture();
    f.fetchGmail.mockResolvedValueOnce(Response.json({ id: "thread1", messages: [] }));
    const response = await f.call("get_thread", threadParams);
    expect(response.status).toBe(200);
    expect(f.consume).toHaveBeenCalledOnce();
    expect(f.fetchGmail).toHaveBeenCalledOnce();
    expect(f.revalidate.mock.calls[0]?.[0]).toMatchObject({ dataKinds: expect.arrayContaining(["gmail-attachments"]) });
  });

  it("releases the lease after provider failure and returns a generic app error", async () => {
    const f = await fixture();
    f.fetchGmail.mockResolvedValueOnce(Response.json({ error: "private upstream details" }, { status: 500 }));
    const response = await f.call("list_threads_query");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "App integrations are unavailable" });
    expect(f.consume).toHaveBeenCalledOnce();
    expect(f.fetchGmail).toHaveBeenCalledOnce();
    expect(f.revalidate).toHaveBeenCalledTimes(3);
    expect(f.revalidate.mock.invocationCallOrder[2]).toBeGreaterThan(f.fetchGmail.mock.invocationCallOrder[0]!);
  });

  it("refuses provider egress if the owner revokes consent during token lookup", async () => {
    const f = await fixture();
    f.token.mockImplementationOnce(async () => {
      await f.revoke();
      return "synthetic-google-token";
    });
    expect((await f.call("list_threads_query")).status).toBe(503);
    expect(f.consume).toHaveBeenCalledOnce();
    expect(f.token).toHaveBeenCalledOnce();
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.revalidate).toHaveBeenCalledTimes(3);
  });

  it.each([{ consent: false }, { purpose: "mail-assistance" }])("sends no provider request when app admission refuses (%j)", async options => {
    const f = await fixture(options);
    const response = await f.call("list_threads_query");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "App integrations are unavailable" });
    expect(f.admit).toHaveBeenCalledOnce();
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("keeps refusing an ordinary internal Gmail call without a collection claim", async () => {
    const f = await fixture();
    const response = await f.transport(ownerId, { method: "POST", path: "/read-call", signal: AbortSignal.timeout(1000),
      body: { service: "gmail", action: "list_threads_query", label: "Inbox", connectionId: f.account.id } });
    expect(response.status).toBe(503);
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("keeps the existing Pipedream path without an app collection lease", async () => {
    const f = await fixture({ legacy: true, consent: false });
    const response = await f.call("list_threads_query");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: threads });
    expect(f.fetchLegacyGmail).toHaveBeenCalledOnce();
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.admit).not.toHaveBeenCalled();
  });

  it.each([
    ["get_thread", threadParams, "/read-call"],
    ["send_draft", { draftId: "draft1" }, "/call"],
    ["delete_draft", { draftId: "draft1" }, "/call"],
  ] as const)("requires native collection admission for %s on both mounted routes", async (action, params, path) => {
    const f = await fixture({ consent: false });
    const body = { service: "gmail", action, label: "Inbox", params };
    const internal = await f.transport(ownerId, { method: "POST", path, signal: AbortSignal.timeout(1000),
      body: { ...body, connectionId: f.account.id } });
    expect(internal.status).toBe(503);
    expect(f.token).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();

    // The owner-session mount has no collection hook in platform startup.
    const paths = path === "/read-call" ? ["/call", path] : [path];
    for (const publicPath of paths) {
      const ownerSession = await f.platform.request(`/api/integrations${publicPath}`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${f.ownerSession}` }, body: JSON.stringify(body),
      });
      expect.soft(ownerSession.status).toBe(503);
    }
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
  });

  it.each(["app", "chat"] as const)("refuses to send a stored draft with an attachment under text-only %s consent", async surface => {
    const f = await fixture({ consentAttachments: false, ...(surface === "chat" ? { attachments: false, purpose: "mail-assistance" } : {}) });
    f.fetchGmail.mockResolvedValueOnce(Response.json(draftWithAttachment.message));
    if (surface === "app") expect.soft((await f.call("send_draft", { draftId: "draft1" })).status).toBe(502);
    else await expect.soft(f.chatSendDraft()).rejects.toMatchObject({ code: "unavailable" });
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
  });

  it.each([false, true])("protects the editor's draft version end to end (legacy=%s)", async legacy => {
    const f = await fixture({ legacy });
    const provider = legacy ? f.fetchLegacyGmail : f.fetchGmail;
    provider.mockImplementation(async (_input, init) => init?.method === "PUT"
      ? Response.json({ id: "draft1", message: { id: "message3" } }) : Response.json(draftWithAttachment));
    const versionless = await f.call("update_draft", { ...draftParams, draftId: "draft1" });
    expect.soft(versionless.status).toBe(400);
    expect.soft(provider).not.toHaveBeenCalled();
    provider.mockClear();
    const stale = await f.call("update_draft", { ...draftParams, draftId: "draft1", expectedMessageId: "message1" });
    expect.soft(stale.status).toBe(412);
    expect.soft(await stale.json()).toMatchObject({ code: "conflict" });
    expect(provider.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
    const [url] = provider.mock.calls[0]!;
    const target = legacy ? Buffer.from(new URL(String(url)).pathname.split("/proxy/")[1]!, "base64url").toString() : String(url);
    expect(new URL(target).searchParams.toString()).toBe("fields=id%2Cmessage%28id%29");
    provider.mockClear();
    const fresh = await f.call("update_draft", { ...draftParams, draftId: "draft1", expectedMessageId: "message2" });
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toMatchObject({ data: { message: { id: "message3" } } });
    expect(provider.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "PUT"]);
  });

  it("rechecks the app grant after token lookup and before provider dispatch", async () => {
    const f = await fixture();
    f.token.mockImplementationOnce(async () => {
      await setGrant({ gmail: ["get_thread"] });
      return "synthetic-google-token";
    });
    expect.soft((await f.call("list_threads_query")).status).toBe(503);
    expect(f.token).toHaveBeenCalledOnce();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("withholds provider data if the owner removes the app grant during the request", async () => {
    const f = await fixture();
    f.fetchGmail.mockImplementationOnce(async () => {
      await setGrant({ gmail: ["get_thread"] });
      return Response.json(threads);
    });
    expect((await f.call("list_threads_query")).status).toBe(503);
    expect(f.fetchGmail).toHaveBeenCalledOnce();
  });

  it("acknowledges a completed send without returning Gmail data after app grant withdrawal", async () => {
    const f = await fixture();
    f.fetchGmail.mockImplementationOnce(async () => {
      await setGrant({ gmail: ["get_thread"] });
      return Response.json(draftWithAttachment.message);
    });
    const response = await f.call("send_draft", { draftId: "draft1" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { status: "completed", resultWithheld: true } });
    expect(f.fetchGmail).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/drafts\/send$/),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ id: "draft1" }) }));
  });

  it("requires a fresh grant proof in addition to the machine bearer", async () => {
    const f = await fixture();
    expect((await f.call("get_thread", threadParams)).status).toBe(200);
    expect(f.fetchGrant).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(f.fetchGrant.mock.calls[0]?.[1]?.body));
    const check = (token: string, value: unknown) => f.gateway.request(GMAIL_APP_GRANT_PATH, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(value),
    });
    expect((await check(f.ownerSession, body)).status).toBe(401);
    expect((await check(machineToken, { ...body, proof: undefined })).status).toBe(400);
    expect((await check(machineToken, { ...body, ownerId: otherId })).status).toBe(401);
    expect((await check(machineToken, { ...body, action: "send_draft" })).status).toBe(401);
    expect((await check(machineToken, body)).status).toBe(204);
  });

  it("refuses an old reviewed profile on the same connection under a different active OAuth client", async () => {
    const f = await fixture({ activeClientId: "rotated.apps.googleusercontent.com" });
    expect.soft((await f.call("get_thread", threadParams)).status).toBe(503);
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
  });

  it.each([
    ["delete_draft", { draftId: "draft1" }, "DELETE"],
    ["batch_modify", { messageIds: ["message1"], removeLabelIds: ["INBOX"] }, "POST"],
  ])("returns an explicit result on a bodyless legacy %s success", async (action, params, method) => {
    const f = await fixture({ legacy: true, consent: false });
    f.fetchLegacyGmail.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await f.call(action, params);
    expect.soft(response.status).toBe(200);
    expect.soft(await response.json()).toMatchObject({ data: {} });
    expect(f.fetchLegacyGmail).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ method }));
    expect(f.admit).not.toHaveBeenCalled();
  });

  it("cancels an oversized legacy thread before the SDK can buffer the complete provider response", async () => {
    const f = await fixture({ legacy: true, consent: false });
    const bytes = Buffer.from(JSON.stringify({ id: "thread1", content: "x".repeat(4 * 1024 * 1024) }));
    let offset = 0;
    const cancel = vi.fn();
    f.fetchLegacyGmail.mockResolvedValueOnce(new Response(new ReadableStream({
      pull(controller) {
        if (offset >= bytes.length) return controller.close();
        const chunk = bytes.subarray(offset, offset + 64 * 1024);
        offset += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel,
    }), { headers: { "content-type": "application/json" } }));
    expect((await f.call("get_thread", threadParams)).status).toBe(503);
    expect.soft(cancel).toHaveBeenCalledOnce();
    expect(offset).toBeLessThan(bytes.length);
    expect(f.fetchLegacyGmail).toHaveBeenCalledOnce();
    expect(f.admit).not.toHaveBeenCalled();
  });

  it("refuses replacement content at the native send-draft transport before token lookup", async () => {
    const f = await fixture();
    await expect.soft(f.pipedream.proxyPost({
      externalUserId: handle, accountId: f.account.pipedream_account_id,
      url: `${gmailEndpoint}gmail/v1/users/me/drafts/send`,
      body: { id: "draft1", message: { raw: "Zml4dHVyZQ" } },
    })).rejects.toThrow("Gmail request unavailable");
    expect(f.token).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it.each([{ references: undefined }, { references: [] }])("adds the validated parent to References when the reply has $references", async ({ references }) => {
    const f = await fixture();
    const response = await f.call("create_reply_draft", { ...draftParams, threadId: "thread1", inReplyTo: "<parent@example.test>", references });
    expect(response.status).toBe(200);
    const body = JSON.parse(String(f.fetchGmail.mock.calls[0]?.[1]?.body));
    expect(body.message.threadId).toBe("thread1");
    const mime = Buffer.from(body.message.raw, "base64url").toString("utf8");
    expect(mime).toContain("In-Reply-To: <parent@example.test>\r\n");
    expect(mime).toContain("References: <parent@example.test>\r\n");
  });
});
