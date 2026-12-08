import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppCapabilityRoutes } from "../../../packages/gateway/src/app-capabilities/routes.js";
import { createBotIntegrationClient, createPlatformIntegrationTransport } from "../../../packages/gateway/src/bots/integration-client.js";
import { createGoogleCollectionAdmissionForPlatform } from "../../../packages/gateway/src/google-data/register-collection-admission.js";
import { createNativeGmailClient } from "../../../packages/gateway/src/integrations/native-gmail/client.js";
import { createPipedreamClient } from "../../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../../packages/gateway/src/integrations/routes.js";
import { markAuthContextReady, requireRequestPrincipal, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { insertContainer } from "../../../packages/platform/src/db.js";
import { createPlatformGoogleCollectionAdmission } from "../../../packages/platform/src/google-collection-admission.js";
import { registerInternalIntegrationRoutes } from "../../../packages/platform/src/internal-integration-route-registration.js";
import { buildPlatformVerificationToken } from "../../../packages/platform/src/platform-token.js";
import { createTestIntegrationDb } from "../../integrations/native-integration-db-test-helper.js";
import { createTestPlatformDb } from "../../platform/native-platform-db-test-helper.js";
import { consentInput, profileInput } from "../google-data/fixtures.js";

const ownerId = "user_mail_owner";
const otherId = "user_other_owner";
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
  await setGrant({ gmail: ["list_threads_query", "get_thread", "delete_draft", "create_html_draft"] });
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
} = {}) {
  const createUser = (id: string, userHandle: string) => db.ensureUser({
    clerkId: id, handle: userHandle, displayName: userHandle, email: `${userHandle}@example.test`,
    containerId: userHandle, pipedreamExternalId: userHandle,
  });
  const owner = await createUser(ownerId, handle);
  const other = await createUser(otherId, "other-owner");
  await insertContainer(platformDb, { handle, clerkUserId: ownerId, port: 5001, shellPort: 6001, status: "running" });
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
      recipientChain: [{ recipientId: "gmail", accountId: "matrix-native-gmail", endpoint: gmailEndpoint }],
    }),
    ownerId: accountOwner.clerk_id, purposeId: options.purpose ?? purposeId, allowedModels: ["none"], dataKinds,
    evidence: { ...profileInput().evidence, reviewedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString() },
    disclosure: { revision: 1, recipients: [{ recipientId: "gmail", name: "Gmail", role: "Mailbox provider" }], purpose: "Display and manage mail in Matrix OS" },
  }, 0);
  if (options.consent !== false) await data.repository.recordConsent(consentInput(profile.id, {
    ownerId: accountOwner.clerk_id, googleAccountId: account.id, purposeId: profile.input.purposeId,
    expiresAt: new Date(now + 1_800_000).toISOString(), dataKinds: options.consentAttachments === false ? textKinds : dataKinds,
  }), 0);

  const consume = vi.spyOn(data.requestLedger, "consume");
  const revalidate = vi.spyOn(data.authority, "revalidate");
  const fetchGmail = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
    init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(threads));
  const fetchLegacyGmail = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(threads));
  vi.stubGlobal("fetch", ((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== "https://api.pipedream.com") throw new Error("Unexpected outbound request");
    if (url.pathname === "/v1/oauth/token") return Promise.resolve(Response.json({ access_token: "synthetic-pipedream-token", token_type: "Bearer", expires_in: 3600 }));
    if (url.pathname === "/v1/connect/apps") return Promise.resolve(Response.json({ data: [], page_info: {} }));
    if (url.pathname.startsWith("/v1/connect/test-project/proxy/")) return fetchLegacyGmail(input, init);
    throw new Error("Unexpected Pipedream request");
  }) satisfies typeof fetch);
  const token = vi.fn(async () => "synthetic-google-token");
  const legacy = await createPipedreamClient({ clientId: "fixture", clientSecret: "fixture", projectId: "test-project" });
  const pipedream = createNativeGmailClient({ legacy, oauth: { token }, fetcher: fetchGmail });
  const googleCollection = createPlatformGoogleCollectionAdmission({ integrationDb: db, platformSecret: secret,
    createAdmission: createGoogleCollectionAdmissionForPlatform });
  const admit = vi.spyOn(googleCollection, "admit");
  const platform = new Hono();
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
  const gateway = new Hono();
  gateway.use("*", async (c, next) => {
    setPlatformVerifiedPrincipal(c, ownerId);
    markAuthContextReady(c);
    await next();
  });
  gateway.route(bridgePath, createAppCapabilityRoutes({ homePath, ownerIds: [ownerId],
    resolveOwner: c => requireRequestPrincipal(c).userId, integrations: createBotIntegrationClient(transport), aiAllowed: async () => false }));
  const call = (action: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    gateway.request(bridgePath, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "mail", input: { kind: "integrations.call", service: "gmail", action, params, label: "Inbox", ...extra } }) });
  return { call, fetchGmail, fetchLegacyGmail, token, admit, consume, revalidate, transport, account,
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
});
