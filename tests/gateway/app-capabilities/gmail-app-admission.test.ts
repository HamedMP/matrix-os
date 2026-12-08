import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAppIntegrationCapabilities } from "../../../packages/gateway/src/server/app-capabilities.js";
import { createBotIntegrationClient, createPlatformIntegrationTransport } from "../../../packages/gateway/src/bots/integration-client.js";
import { createGoogleCollectionAdmissionForPlatform } from "../../../packages/gateway/src/google-data/register-collection-admission.js";
import { withGmailDraftVersion } from "../../../packages/gateway/src/integrations/gmail-draft-version.js";
import type { PipedreamConnectClient } from "../../../packages/gateway/src/integrations/pipedream.js";
import { createNativeGmailRuntime } from "../../../packages/gateway/src/integrations/native-gmail/runtime.js";
import { createPipedreamClient } from "../../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../../packages/gateway/src/integrations/routes.js";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { delegatedIntegrationHeaders } from "../../../packages/gateway/src/integrations/delegated-identity.js";
import { insertUserMachine } from "../../../packages/platform/src/db.js";
import { createPlatformGoogleCollectionAdmission } from "../../../packages/platform/src/google-collection-admission.js";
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
const observedDraft = { draftId: "draft1", expectedMessageId: "message2" };
const reviewedDraft = { ...draftParams, ...observedDraft };
const mailActions = ["list_threads_query", "get_thread", "delete_draft", "create_html_draft",
  "send_draft", "update_draft", "create_reply_draft", "batch_modify", "list_drafts", "list_messages", "search", "list_threads", "list_history"];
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

async function setManifest(extra: Record<string, unknown> = {}) {
  await writeFile(join(homePath, "apps/mail/matrix.json"), JSON.stringify({
    name: "Mail", slug: "mail", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0",
    scope: "personal", listingTrust: "first_party", ...extra,
  }));
}

beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), "gmail-app-admission-"));
  await mkdir(join(homePath, "apps/mail"), { recursive: true });
  await mkdir(join(homePath, "system"));
  await setManifest();
  await setGrant({ gmail: mailActions });
  ({ db } = await createTestIntegrationDb());
  ({ db: platformDb } = await createTestPlatformDb());
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
  deletionProtection?: boolean;
} = {}) {
  let guardDb = platformDb;
  if (options.deletionProtection) {
    vi.stubEnv("ACCOUNT_DELETION_SECRET", "s".repeat(32));
    // The fixture database is one session, where the exclusive owner lock never blocks. Model it: this
    // owner's guarded transactions run one at a time, as they do across connections in production, and on a
    // second database, so no other request's query lands inside the open transaction.
    const { db: locks } = await createTestPlatformDb();
    let held: Promise<unknown> = Promise.resolve();
    guardDb = { ...platformDb, transaction: work => {
      const run = held.then(() => locks.transaction(work));
      held = run.then(() => undefined, () => undefined);
      return run;
    } };
  }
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
  const fetchGmail = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith("/drafts/draft1")) return Response.json(draftWithAttachment);
    return Response.json(threads);
  });
  const fetchLegacyGmail = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(threads));
  const gateway = new Hono();
  gateway.use("*", authMiddleware(machineToken));
  const unexpectedFetch = vi.fn(() => { throw new Error("Unexpected outbound request"); });
  vi.stubGlobal("fetch", ((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === "https://gmail.googleapis.com") return fetchGmail(input, init);
    if (url.origin !== "https://api.pipedream.com") return unexpectedFetch();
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
    createAdmission: createGoogleCollectionAdmissionForPlatform });
  const admitToPlatform = googleCollection.admit.bind(googleCollection);
  const admit = vi.spyOn(googleCollection, "admit").mockImplementation(admitToPlatform);
  const platform = new Hono();
  const verifyOwner = createGmailOwnerSessionVerifier(undefined, secret);
  const ownerSession = await issueSyncJwt({ secret, clerkUserId: ownerId, handle,
    sessionProvenance: "clerk-browser", gatewayUrl: "https://gateway.invalid" });
  platform.route("/api/integrations", createIntegrationRoutes({ db, pipedream, webhookSecret: "synthetic",
    resolveUserId: async c => await verifyOwner({ ownerId, handle, authorization: c.req.header("authorization") }) ? owner.id : null }));
  registerInternalIntegrationRoutes(platform, { db: guardDb, platformSecret: secret,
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
  registerAppIntegrationCapabilities(gateway, { homePath, ownerIds: [ownerId], integrationTransport: transport });
  const call = (action: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    gateway.request(bridgePath, { method: "POST", headers: { "content-type": "application/json",
      authorization: `Bearer ${machineToken}`, ...delegatedIntegrationHeaders(ownerId, machineToken) },
      body: JSON.stringify({ app: "mail", input: { kind: "integrations.call", service: "gmail", action, params, label: "Inbox", ...extra } }) });
  const chatSendDraft = () => client.call(ownerId, { service: "gmail", action: "send_draft", label: "Inbox",
    connectionId: account.id, params: reviewedDraft, read: false, processingClaim: {
      ownerId, googleAccountId: account.id, runId: "run-fixture", runtimeHandle: `runtime_${"a".repeat(32)}`,
      executionGeneration: "1", purposeId: profile.input.purposeId, profileId: profile.id, profileRevision: profile.revision,
      routeDigest: routeDigest({ ...profile.input.binding, model: "none" }), consentId: consent!.id,
      consentRevision: consent!.revision, policyExpiresAt: consent!.input.expiresAt, collectionExpiresAt: new Date(now + 60_000).toISOString(),
    } });
  return { call, fetchGmail, fetchLegacyGmail, token, admit, admitToPlatform, consume, revalidate, transport, account, platform,
    ownerSession: ownerSession.token, unexpectedFetch, pipedream, chatSendDraft,
    revoke: () => data.repository.revokeAccount(ownerId, account.id) };
}

describe("native Gmail through the app capability route", () => {
  it.each([
    ["list_threads_query", { labelIds: ["INBOX"] }, "/read-call", "GET"],
    ["delete_draft", observedDraft, "/call", "POST"],
  ])("admits %s once and checks the lease before sending and after completion", async (action, params, path, method) => {
    const f = await fixture({ consentAttachments: false });
    const response = await f.call(action, params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ service: "gmail", action, ...(method === "GET" ? { data: threads } : {}) });
    expect(f.admit).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ id: f.account.id }), path);
    expect(f.consume).toHaveBeenCalledOnce();
    const methods = method === "POST" ? ["GET", "POST"] : ["GET"];
    expect(f.fetchGmail.mock.calls.map(([, init]) => init?.method)).toEqual(methods);
    // Discard moves the exact version the owner saw to Trash; nothing is deleted for good.
    if (method === "POST") expect(f.fetchGmail.mock.calls[1]).toEqual([expect.stringMatching(/\/messages\/message2\/trash$/), expect.objectContaining({ body: undefined })]);
    expect(f.revalidate).toHaveBeenCalledTimes(methods.length + 2);
    expect(f.revalidate.mock.calls[0]?.[0]).toMatchObject({ ownerId, googleAccountId: f.account.id, dataKinds: textKinds });
    f.fetchGmail.mock.invocationCallOrder.forEach((providerSend, index) => {
      expect(f.revalidate.mock.invocationCallOrder[index + 1]).toBeLessThan(providerSend);
      expect(f.revalidate.mock.invocationCallOrder[index + 2]).toBeGreaterThan(providerSend);
    });
  });

  it("refuses an app grant without Gmail before admission", async () => {
    const f = await fixture();
    await setGrant({});
    expect((await f.call("list_threads_query")).status).toBe(403);
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("admits the Mail manifest as it ships, hidden from the launcher, only under its explicit grant", async () => {
    const f = await fixture();
    await setManifest({ hidden: true });
    expect.soft((await f.call("list_threads_query")).status).toBe(200);
    // Hiding grants nothing: imported or ungranted hidden apps stay refused.
    await setManifest({ hidden: true, installed_from: "gallery" });
    expect.soft((await f.call("list_threads_query")).status).toBe(403);
    await setManifest({ hidden: true });
    await rm(join(homePath, "system/app-capabilities.json"));
    expect.soft((await f.call("list_threads_query")).status).toBe(403);
    expect(f.fetchGmail).toHaveBeenCalledOnce();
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

  it("completes an admitted native read without calling back to the source runtime", async () => {
    const f = await fixture();
    expect((await f.call("list_threads_query")).status).toBe(200);
    expect(f.unexpectedFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["dispatch", "during-account"], ["release", "during-account"],
    ["dispatch", "after-consent"], ["release", "after-consent"],
  ])("checks durable consent at %s when revocation is timed %s", async (phase, timing) => {
    const f = await fixture();
    const getConnectedService = db.getConnectedService.bind(db);
    let pause: (() => Promise<void>) | undefined;
    let checks = 0;
    let revoked = false;
    vi.spyOn(db, "getConnectedService").mockImplementation(async id => {
      const account = await getConnectedService(id);
      await pause?.();
      return account;
    });
    const arm = () => {
      // Exercise revocation during a real account read and probe any lookup left
      // after consent revalidation, where a late revocation must still be honored.
      const consentChecks = f.revalidate.mock.calls.length;
      pause = async () => {
        checks++;
        if (timing === "after-consent" && f.revalidate.mock.calls.length === consentChecks) return;
        pause = undefined;
        await f.revoke();
        revoked = true;
      };
    };
    if (phase === "dispatch") {
      f.token.mockImplementationOnce(async () => { arm(); return "synthetic-google-token"; });
      f.fetchGmail.mockImplementationOnce(async () => { pause = undefined; return Response.json(threads); });
    } else f.fetchGmail.mockImplementationOnce(async () => { arm(); return Response.json(threads); });
    const response = await f.call("list_threads_query");
    if (timing === "during-account") expect(revoked).toBe(true);
    expect.soft(response.status).toBe(revoked ? 503 : 200);
    expect.soft(await response.json()).toEqual(revoked ? { error: "App integrations are unavailable" }
      : { data: threads, action: "list_threads_query", service: "gmail" });
    expect(f.fetchGmail).toHaveBeenCalledTimes(revoked && phase === "dispatch" ? 0 : 1);
    expect(checks).toBeGreaterThan(0);
  });

  it.each(["dispatch", "release"])("revalidates canonical account status alongside consent at %s", async phase => {
    const f = await fixture();
    const getConnectedService = db.getConnectedService.bind(db);
    let expire = false;
    vi.spyOn(db, "getConnectedService").mockImplementation(async id => {
      const previous = await getConnectedService(id);
      if (expire) {
        expire = false;
        // A failed native OAuth refresh can expire the connection with consent still active.
        await db.raw("UPDATE connected_services SET status = 'expired' WHERE id = $1", [id]);
      }
      return previous;
    });
    if (phase === "dispatch") f.token.mockImplementationOnce(async () => { expire = true; return "synthetic-google-token"; });
    else f.fetchGmail.mockImplementationOnce(async () => { expire = true; return Response.json(threads); });
    const response = await f.call("list_threads_query");
    expect.soft(response.status).toBe(503);
    expect.soft(await response.json()).toEqual({ error: "App integrations are unavailable" });
    expect(f.fetchGmail).toHaveBeenCalledTimes(phase === "dispatch" ? 0 : 1);
  });

  it.each(["consent", "account"])("reads the app grant in the same final snapshot as %s", async changed => {
    const f = await fixture();
    const { requestLedger: ledger, repository } = db.googleData!;
    const grantLookup = ledger.appGrantCurrent.bind(ledger), snapshot = repository.snapshot.bind(repository);
    let armed = false;
    // Durable state changes just before whichever dispatch read answers "is this grant still current".
    const change = async () => {
      if (!armed) return;
      armed = false;
      if (changed === "consent") await f.revoke();
      else await db.raw("UPDATE connected_services SET status = 'expired' WHERE id = $1", [f.account.id]);
    };
    vi.spyOn(ledger, "appGrantCurrent").mockImplementation(async value => { await change(); return grantLookup(value); });
    vi.spyOn(repository, "snapshot").mockImplementation(async (key, live) => { if (live?.appGrant) await change(); return snapshot(key, live); });
    f.token.mockImplementationOnce(async () => { armed = true; return "synthetic-google-token"; });
    expect.soft((await f.call("list_threads_query")).status).toBe(503);
    expect.soft(armed).toBe(false);
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("sends nothing to Gmail once the grant revision the call was admitted under no longer exists", async () => {
    const f = await fixture();
    let erased = 0;
    f.token.mockImplementationOnce(async () => {
      erased = (await db.raw("DELETE FROM google_app_grant_revisions WHERE owner_id = $1 RETURNING app_id", [ownerId])).rows.length;
      return "synthetic-google-token";
    });
    expect.soft((await f.call("list_threads_query")).status).toBe(503);
    expect.soft(erased).toBe(1);
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it.each([false, true])("rejects expanded Gmail URL parameters before admission (legacy=%s)", async legacy => {
    const f = await fixture({ legacy });
    for (const action of ["list_threads_query", "list_drafts"]) {
      const params = { query: "日".repeat(1000) };
      const response = await f.call(action, params);
      expect.soft(response.status).toBe(400);
      expect.soft(await response.json()).toEqual({ error: "Invalid integration request" });
      const platformResponse = await f.transport(ownerId, { method: "POST", path: "/read-call", signal: AbortSignal.timeout(5000),
        body: { service: "gmail", action, label: "Inbox", connectionId: f.account.id, params } });
      expect.soft(platformResponse.status).toBe(400);
      expect.soft(await platformResponse.json()).toEqual({ error: "Invalid action parameters" });
    }
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.fetchLegacyGmail).not.toHaveBeenCalled();
  });

  it("rejects encoded URL overflow in the existing Gmail list and search actions", async () => {
    const f = await fixture();
    const query = "日".repeat(1000);
    for (const [action, params] of [["list_messages", { query }], ["search", { query }],
      ["list_threads", { pageToken: query }], ["list_history", { startHistoryId: "42", pageToken: query }]] as const) {
      const response = await f.call(action, params);
      expect.soft(response.status).toBe(400);
      expect.soft(await response.json()).toEqual({ error: "Invalid integration request" });
    }
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
  });

  it("tells Mail a draft is too large before admission, not after MIME encoding", async () => {
    const f = await fixture();
    const response = await f.call("create_html_draft", { ...draftParams, bodyText: "x".repeat(46_000),
      attachments: Array.from({ length: 10 }, (_, i) => ({ filename: `${"日".repeat(254)}${i}`, mimeType: "text/plain", contentBase64: "" })) });
    expect.soft(response.status).toBe(413);
    expect.soft(await response.json()).toEqual({ error: "This draft is too large. Remove attachments or shorten it.", code: "too_large" });
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.fetchGmail).not.toHaveBeenCalled();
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
    ["send_draft", reviewedDraft, "/call"],
    ["delete_draft", observedDraft, "/call"],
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
    if (surface === "app") expect.soft((await f.call("send_draft", reviewedDraft)).status).toBe(502);
    else await expect.soft(f.chatSendDraft()).rejects.toMatchObject({ code: "unavailable" });
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
  });

  it.each([false, true])("protects the editor's draft version end to end (legacy=%s)", async legacy => {
    const f = await fixture({ legacy });
    const provider = legacy ? f.fetchLegacyGmail : f.fetchGmail;
    const gmailPath = (url: unknown) => (legacy ? Buffer.from(new URL(String(url)).pathname.split("/proxy/")[1]!, "base64url").toString() : String(url)).split("/me/")[1]!.split("?")[0];
    provider.mockImplementation(async (url, init) => gmailPath(url) === "drafts"
      ? Response.json({ id: "draft2", message: { id: "message3" } }) : Response.json(draftWithAttachment));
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
    expect(new URL(target).searchParams.toString()).toBe("fields=id%2Cmessage%28id%2ClabelIds%29");
    provider.mockClear();
    const fresh = await f.call("update_draft", { ...draftParams, draftId: "draft1", expectedMessageId: "message2" });
    expect(fresh.status).toBe(200);
    // The save is a new draft; the unchanged version it replaces goes to Trash.
    expect(await fresh.json()).toMatchObject({ data: { id: "draft2", message: { id: "message3" }, competingDraft: false } });
    expect(provider.mock.calls.map(([url, init]) => `${init?.method} ${gmailPath(url)}`))
      .toEqual(["GET drafts/draft1", "POST drafts", "GET drafts/draft1", "POST messages/message2/trash"]);
  });

  it.each(["send_draft", "update_draft"])("leaves a draft edited in Gmail after the version check untouched by %s", async action => {
    const f = await fixture();
    let version = "message2";
    f.fetchGmail.mockImplementation(async (url, init) => {
      if (init?.method === "GET") return Response.json({ id: "draft1", message: { id: version } });
      // The owner edits the draft in Gmail while the mutation is on its way: same draft id, new message id.
      version = "message9";
      return Response.json(String(url).endsWith("/drafts") ? { id: "draft2", message: { id: "message3" } } : { id: "sent1", threadId: "thread1" });
    });
    const response = await f.call(action, reviewedDraft);
    expect.soft(response.status).toBe(200);
    expect.soft(await response.json()).toMatchObject({ data: action === "send_draft" ? { id: "sent1", sent: true, draftKept: true }
      : { id: "draft2", message: { id: "message3" }, competingDraft: true } });
    // No request consumed, replaced or trashed the edited draft.
    expect(f.fetchGmail.mock.calls.map(([url, init]) => `${init?.method} ${String(url).split("/me/")[1]!.split("?")[0]}`))
      .toEqual(["GET drafts/draft1", action === "send_draft" ? "POST messages/send" : "POST drafts", "GET drafts/draft1"]);
  });

  it.each(["send_draft", "delete_draft"])("requires and checks the observed message version for %s", async action => {
    const f = await fixture();
    const versionless = await f.call(action, { draftId: "draft1" });
    expect.soft(versionless.status).toBe(400);
    expect.soft(f.fetchGmail).not.toHaveBeenCalled();
    f.fetchGmail.mockClear();
    const draft = action === "send_draft" ? reviewedDraft : observedDraft;
    const stale = await f.call(action, { ...draft, expectedMessageId: "message1" });
    expect.soft(stale.status).toBe(412);
    expect.soft(await stale.json()).toMatchObject({ code: "conflict" });
    expect(f.fetchGmail.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
    // A version replaced in Gmail after the check no longer exists when the trash request arrives: nothing is trashed.
    f.fetchGmail.mockImplementation(async (_url, init) => init?.method === "GET" ? Response.json(draftWithAttachment) : new Response(null, { status: 404 }));
    if (action === "delete_draft") expect.soft((await f.call(action, draft)).status).toBe(412);
  });

  it("sends the exact content the owner reviewed as a new message, then trashes the unchanged draft", async () => {
    const f = await fixture();
    const response = await f.call("send_draft", { ...reviewedDraft, threadId: "thread1" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { sent: true, draftKept: false } });
    expect(f.fetchGmail.mock.calls.map(([url, init]) => `${init?.method} ${String(url).split("/me/")[1]!.split("?")[0]}`))
      .toEqual(["GET drafts/draft1", "POST messages/send", "GET drafts/draft1", "POST messages/message2/trash"]);
    const body = JSON.parse(String(f.fetchGmail.mock.calls[1]![1]?.body));
    expect(Object.keys(body).sort()).toEqual(["raw", "threadId"]);
    expect(Buffer.from(body.raw, "base64url").toString()).toContain("Subject: Re: Mail\r\n");
  });

  const draftVersion = Response.json.bind(Response, { id: "draft1", message: { id: "message2" } });
  const sendUncertain = { error: "This message may already have been sent. Check Sent before sending it again.", code: "send_uncertain" };

  it("sends a confirmed draft once when Gmail accepts it and the reply is lost", async () => {
    const f = await fixture();
    let sends = 0;
    f.fetchGmail.mockImplementation(async (url, init) => {
      if (init?.method === "GET") return draftVersion();
      sends++;
      // Gmail took the message; its reply never arrives.
      throw new TypeError("fetch failed");
    });
    for (const _attempt of ["send", "retry"]) {
      const response = await f.call("send_draft", reviewedDraft);
      expect.soft(response.status).toBe(409);
      expect.soft(await response.json()).toEqual(sendUncertain);
    }
    expect(sends).toBe(1);
    // The chat agent's client reads the same refusal, and it is not an unknown effect: nothing was sent again.
    await expect(f.chatSendDraft()).rejects.toMatchObject({ code: "send_uncertain", effectUnknown: false });
    expect(sends).toBe(1);
  });

  it("answers a repeat of a confirmed send from its record and finishes the tidy-up", async () => {
    const f = await fixture();
    let sends = 0, trashFails = true;
    f.fetchGmail.mockImplementation(async (url, init) => {
      if (init?.method === "GET") return draftVersion();
      if (!String(url).endsWith("/messages/send")) return trashFails ? new Response(null, { status: 500 }) : Response.json({});
      sends++;
      return Response.json({ id: "sent1", threadId: "thread1" });
    });
    const first = await f.call("send_draft", reviewedDraft);
    // The sent draft could not be removed, so the same version is still in Drafts.
    expect.soft(await first.json()).toMatchObject({ data: { id: "sent1", sent: true, draftKept: true } });
    trashFails = false;
    const repeat = await f.call("send_draft", reviewedDraft);
    expect.soft(repeat.status).toBe(200);
    expect.soft(await repeat.json()).toEqual({ service: "gmail", action: "send_draft", data: { sent: true, alreadySent: true, draftKept: false } });
    expect(sends).toBe(1);
  });

  it.each(["refused", "never dispatched"])("lets the owner send again after a send Gmail %s", async failure => {
    const f = await fixture();
    let sends = 0;
    f.fetchGmail.mockImplementation(async (url, init) => {
      if (init?.method === "GET") return draftVersion();
      if (!String(url).endsWith("/messages/send")) return Response.json({});
      return ++sends === 1 && failure === "refused" ? new Response(null, { status: 400 }) : Response.json({ id: "sent1" });
    });
    // The token lookup fails after the version read, before anything is sent.
    if (failure === "never dispatched") f.token.mockResolvedValueOnce("synthetic-google-token").mockRejectedValueOnce(new Error("token unavailable"));
    expect.soft((await f.call("send_draft", reviewedDraft)).status).toBeGreaterThanOrEqual(500);
    const retry = await f.call("send_draft", reviewedDraft);
    expect.soft(retry.status).toBe(200);
    expect.soft(await retry.json()).toMatchObject({ data: { id: "sent1", sent: true, draftKept: false } });
    expect(sends).toBe(failure === "refused" ? 2 : 1);
  });

  it("serializes two saves of the same draft through preflight and replacement", async () => {
    const f = await fixture();
    const firstWrite = Promise.withResolvers<void>();
    const finishWrite = Promise.withResolvers<void>();
    let trashed = false;
    f.fetchGmail.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/drafts")) {
        firstWrite.resolve();
        await finishWrite.promise;
        return Response.json({ id: "draft2", message: { id: "message3" } });
      }
      if (init?.method === "POST") trashed = true;
      return trashed && init?.method === "GET" ? new Response(null, { status: 404 })
        : Response.json({ id: observedDraft.draftId, message: { id: observedDraft.expectedMessageId } });
    });
    const first = f.call("update_draft", { ...draftParams, ...observedDraft });
    await Promise.race([firstWrite.promise, first.then(response => { throw new Error(`First save returned ${response.status} before its write`); })]);
    const preflight = vi.spyOn(f.pipedream, "proxyGet");
    const secondAdmitted = Promise.withResolvers<void>();
    f.admit.mockImplementationOnce(async (...args) => {
      const lease = await f.admitToPlatform(...args);
      secondAdmitted.resolve();
      return lease;
    });
    const second = f.call("update_draft", { ...draftParams, ...observedDraft });
    try {
      await Promise.race([secondAdmitted.promise, second.then(response => { throw new Error(`Second save returned ${response.status} before admission`); })]);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect.soft(preflight).not.toHaveBeenCalled();
    } finally { finishWrite.resolve(); }
    const [saved, stale] = await Promise.all([first, second]);
    expect.soft(saved.status).toBe(200);
    expect.soft(stale.status).toBe(412);
    expect(f.fetchGmail.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET", "POST", "GET"]);
  });

  it("serializes draft mutations across platform instances that share only the database", async () => {
    vi.resetModules();
    const other = await import("../../../packages/gateway/src/integrations/gmail-draft-version.js");
    let version = observedDraft.expectedMessageId, writes = 0;
    const client = { proxyGet: async () => ({ id: observedDraft.draftId, message: { id: version } }) } as unknown as PipedreamConnectClient;
    const save = (run: typeof withGmailDraftVersion) => run(client, { externalUserId: handle, accountId: "apn_fixture" }, "delete_draft", observedDraft, [], async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      version = `message${3 + writes++}`;
    }, db.googleData!.requestLedger);
    const results = await Promise.allSettled([save(withGmailDraftVersion), save(other.withGmailDraftVersion)]);
    expect.soft(writes).toBe(1);
    expect(results.map(result => result.status === "rejected" ? result.reason.statusCode : "saved").sort()).toEqual([412, "saved"]);
  });

  it.each([
    ["list_threads_query", {}, 1], ["send_draft", reviewedDraft, 1], ["send_draft", reviewedDraft, 2], ["delete_draft", observedDraft, 2],
    // With account-deletion protection the call holds the owner lock; the withdrawal must not wait for it.
    ["send_draft", reviewedDraft, 2, true], ["delete_draft", observedDraft, 2, true],
  ] as const)("sends nothing more to Gmail once the app grant is withdrawn during %s token lookup %#", async (action, params, lookup, deletionProtection = false) => {
    const f = await fixture({ deletionProtection });
    const ledger = db.googleData!.requestLedger;
    const record = ledger.appGrantCurrent.bind(ledger);
    const recorded = Promise.withResolvers<void>();
    const reported = vi.spyOn(ledger, "appGrantCurrent");
    f.token.mockImplementation(async () => {
      if (f.token.mock.calls.length === lookup) {
        // The runtime reports its changed grant while the platform still waits for the token.
        reported.mockImplementation(async value => { const current = await record(value); recorded.resolve(); return current; });
        await setGrant({ gmail: ["get_thread"] });
        // A report still waiting after this long lost the race: the call goes on as it would in production.
        await Promise.race([recorded.promise, new Promise(resolve => setTimeout(resolve, 4000))]);
      }
      return "synthetic-google-token";
    });
    const response = await f.call(action, params);
    expect.soft(response.status).toBeGreaterThanOrEqual(500);
    expect(f.token).toHaveBeenCalledTimes(lookup);
    // The second lookup belongs to the mutation: only the version read before it reached Gmail.
    expect(f.fetchGmail.mock.calls.map(([, init]) => init?.method)).toEqual(lookup === 2 ? ["GET"] : []);
  });

  it("stops a waiting send when the platform's call limit is full as the grant is withdrawn", async () => {
    const f = await fixture();
    const ledger = db.googleData!.requestLedger;
    const record = ledger.appGrantCurrent.bind(ledger);
    const recorded = Promise.withResolvers<void>(), stuck = Promise.withResolvers<void>();
    const reported = vi.spyOn(ledger, "appGrantCurrent");
    const list = db.listConnectedServices.bind(db);
    let hold = false, limited = false;
    vi.spyOn(db, "listConnectedServices").mockImplementation(async id => { if (hold) await stuck.promise; return list(id); });
    const held: Promise<Response>[] = [];
    f.token.mockImplementation(async () => {
      if (f.token.mock.calls.length === 2) {
        // The send holds one platform slot. Ordinary calls from the runtime take the rest and stay in flight,
        // until the real limiter refuses the next one.
        hold = true;
        for (let n = 0; n < 9 && !limited; n++) {
          const call = Promise.resolve(f.platform.fetch(new Request(baseUrl, { headers: {
            authorization: `Bearer ${machineToken}`, ...delegatedIntegrationHeaders(ownerId, machineToken) } })));
          limited = await Promise.race([call.then(response => response.status === 429), new Promise<boolean>(resolve => setTimeout(resolve, 100, false))]);
          if (!limited) held.push(call);
        }
        reported.mockImplementation(async value => { const current = await record(value); recorded.resolve(); return current; });
        await setGrant({ gmail: ["get_thread"] });
        await Promise.race([recorded.promise, new Promise(resolve => setTimeout(resolve, 4000))]);
      }
      return "synthetic-google-token";
    });
    const response = await f.call("send_draft", reviewedDraft);
    stuck.resolve();
    await Promise.all(held);
    expect.soft(limited).toBe(true);
    expect.soft(response.status).toBeGreaterThanOrEqual(500);
    expect(f.fetchGmail.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
  });

  it("stops a waiting send when its grant withdrawal cannot be delivered at all", async () => {
    const f = await fixture();
    const ledger = db.googleData!.requestLedger;
    const record = ledger.appGrantCurrent.bind(ledger);
    let down = false;
    vi.spyOn(ledger, "appGrantCurrent").mockImplementation(async value => {
      if (down) throw new Error("ledger unavailable");
      return record(value);
    });
    f.token.mockImplementation(async () => {
      if (f.token.mock.calls.length === 2) {
        down = true;
        await setGrant({ gmail: ["get_thread"] });
        // Long enough for the runtime to see the change and for all three report attempts to fail.
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
      return "synthetic-google-token";
    });
    const response = await f.call("send_draft", reviewedDraft);
    expect.soft(response.status).toBeGreaterThanOrEqual(500);
    expect(f.fetchGmail.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
  });

  it("delivers a grant withdrawal past a full call queue and retries a failed attempt", async () => {
    const stuck = Promise.withResolvers<Response>();
    let reports = 0;
    const transport = createPlatformIntegrationTransport({ baseUrl, machineToken, fetchImpl: async url => {
      if (!String(url).endsWith("/gmail/app-grant")) return stuck.promise;
      return ++reports === 1 ? Response.json({ error: "busy" }, { status: 503 }) : Response.json({ ok: true });
    } });
    const signal = AbortSignal.timeout(8000);
    const calls = Array.from({ length: 6 }, () => transport(ownerId, { method: "GET", path: "/", signal }));
    try {
      await createBotIntegrationClient(transport).reportAppGrant(ownerId, { appId: "mail", grantSource: randomUUID(), grantRevision: 2 }, signal);
      expect(reports).toBe(2);
    } finally { stuck.resolve(Response.json([])); await Promise.all(calls); }
  });

  it("withholds provider data if the owner removes the app grant during the request", async () => {
    const f = await fixture();
    f.fetchGmail.mockImplementationOnce(async () => {
      await setGrant({ gmail: ["get_thread"] });
      return Response.json(threads);
    });
    const response = await f.call("list_threads_query");
    expect.soft(response.status).toBe(403);
    expect.soft(await response.json()).toEqual({ error: "App integration access denied" });
    expect(f.fetchGmail).toHaveBeenCalledOnce();
  });

  it("acknowledges a completed send without returning Gmail data after app grant withdrawal", async () => {
    const f = await fixture();
    const respond = f.fetchGmail.getMockImplementation()!;
    f.fetchGmail.mockImplementation(async (url, init) => {
      if (init?.method !== "POST") return respond(url, init);
      await setGrant({ gmail: ["get_thread"] });
      return Response.json(draftWithAttachment.message);
    });
    const response = await f.call("send_draft", reviewedDraft);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ service: "gmail", action: "send_draft", data: { status: "completed", resultWithheld: true } });
    expect(f.fetchGmail).toHaveBeenCalledWith(expect.stringMatching(/\/messages\/send$/), expect.objectContaining({ method: "POST" }));
  });

  it("refuses an old reviewed profile on the same connection under a different active OAuth client", async () => {
    const f = await fixture({ activeClientId: "rotated.apps.googleusercontent.com" });
    expect.soft((await f.call("get_thread", threadParams)).status).toBe(503);
    expect(f.fetchGmail).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
  });

  it.each([
    ["batch_modify", { messageIds: ["message1"], removeLabelIds: ["INBOX"] }, "POST"],
  ])("returns an explicit result on a bodyless legacy %s success", async (action, params, method) => {
    const f = await fixture({ legacy: true, consent: false });
    f.fetchLegacyGmail.mockImplementation(async (_url, init) => init?.method === "GET"
      ? Response.json(draftWithAttachment) : new Response(null, { status: 204 }));
    const response = await f.call(action, params);
    expect.soft(response.status).toBe(200);
    expect.soft(await response.json()).toMatchObject({ data: {} });
    expect(f.fetchLegacyGmail.mock.calls.map(([, init]) => init?.method)).toEqual(method === "DELETE" ? ["GET", "DELETE"] : ["POST"]);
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

  it.each([["send", { id: "draft1" }], ["", undefined]])("refuses a stored draft at the native transport without reviewed content or permanently (%s)", async (path, body) => {
    const f = await fixture();
    const request = { externalUserId: handle, accountId: f.account.pipedream_account_id, url: `${gmailEndpoint}gmail/v1/users/me/drafts/${path || "draft1"}` };
    await expect.soft(body ? f.pipedream.proxyPost({ ...request, body }) : f.pipedream.proxyDelete(request)).rejects.toThrow("Gmail request unavailable");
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
