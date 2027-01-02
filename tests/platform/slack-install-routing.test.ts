import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../packages/platform/src/main.js';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { deleteContainer, insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { isPlatformRuntimeShellPath, shouldServePlatformRuntimeShell } from '../../packages/platform/src/session-routing-middleware.js';
import { setupProxyRoutingTest, cleanupProxyRoutingTest, stubOrchestrator } from './proxy-routing-test-utils.js';

import { createHmac } from "node:crypto";
import { resolveSlackPlatform } from "../../packages/gateway/src/startup/slack-platform.js";
import { createSlackOwnerClient } from "../../packages/gateway/src/startup/slack-owner-client.js";
import { createSlackBridgeRoutes } from "../../packages/gateway/src/startup/slack-bridge.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import { registerSlackPrivatePreviews } from "../../scripts/register-slack-private-preview.js";
import { buildSharedSlackPreviewToken, loadSharedSlackPreview, matchesSharedSlackHome } from "../../packages/platform/src/slack/shared-preview.js";
import { Kysely, sql } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import { getUserMachine } from "../../packages/platform/src/db.js";
import { KyselyPGlite } from "kysely-pglite";
import { bootstrapPlatformSlack } from "../../packages/platform/src/slack-startup.js";

describe('platform-owned Slack setup', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await setupProxyRoutingTest(); });
  afterEach(async () => { await cleanupProxyRoutingTest(db); });

  it.each(['/slack/install', '/slack/oauth/complete'])('keeps %s independent of a customer computer', (path) => {
    expect(isPlatformRuntimeShellPath(path)).toBe(true);
    expect(shouldServePlatformRuntimeShell({ path, isAppDomain: true, userId: 'user_alice', identitySource: 'auth' })).toBe(true);
    expect(shouldServePlatformRuntimeShell({ path, isAppDomain: false, userId: 'user_alice', identitySource: 'auth' })).toBe(false);
    expect(shouldServePlatformRuntimeShell({ path, isAppDomain: true, userId: 'user_alice', identitySource: 'mobile-session' })).toBe(false);
    expect(isPlatformRuntimeShellPath(path + '/other')).toBe(false);
  });

  it.each([
    ['/slack/install', 'running'], ['/slack/install', 'provisioning'],
    ['/slack/oauth/complete', 'running'], ['/slack/oauth/complete', 'provisioning'],
  ] as const)('serves %s while the customer computer is %s', async (path, status) => {
    await deleteContainer(db, 'alice');
    await insertUserMachine(db, { machineId: '9f05824c-8d0a-4d83-9cb4-b312d43ff128', clerkUserId: 'user_alice',
      handle: 'alice', runtimeSlot: 'primary', status, hetznerServerId: 123472, publicIPv4: '203.0.113.25',
      imageVersion: 'older-customer-shell', serverType: 'cpx22', provisionedAt: '2026-04-26T12:00:00.000Z' });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      new Response(String(url) === `http://127.0.0.1:3200${path}` ? 'platform-slack-setup' : 'old-computer-404', { status: String(url).startsWith('http://127.0.0.1:3200/') ? 200 : 404 }));
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret-123',
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: 'user_alice' }) }) });
    const response = await app.request(path, { headers: { host: 'app.matrix-os.com', authorization: 'Bearer clerk-session' } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('platform-slack-setup');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:3200${path}`);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('forwards sign-in refresh for an authenticated installer without a computer', async () => {
    await deleteContainer(db, 'alice');
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('next-action-result'));
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret-123',
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: 'user_alice' }) }) });
    const response = await app.request('/slack/install', {
      method: 'POST',
      headers: { host: 'app.matrix-os.com', authorization: 'Bearer clerk-session', 'next-action': 'refresh-fixture', 'content-type': 'text/plain' },
      body: '["invalidate-clerk-cache"]',
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('next-action-result');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3200/slack/install');
    const init = fetcher.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('next-action')).toBe('refresh-fixture');
    expect(await new Response(init?.body).text()).toBe('["invalidate-clerk-cache"]');
  });
});

const origin = "https://pr-3613---matrix-platform-preview-fixture-ey.a.run.app";
const a = { actorId: "user_alpha", slackUserId: "U123", handle: "pv-2275-12345678", machineId: "aaaaaaaa-1234-4123-8123-123456789abc" };
const b = { actorId: "user_beta", slackUserId: "U456", handle: "pv-2275-01234567", machineId: "bbbbbbbb-1234-4123-8123-123456789abc" };
const profile = { ownerId: a.actorId, organizationId: "org_fixture", internalOrganizationId: "org_internal", teamId: "T123", channelIds: ["C123","C456"], members: [a,b] };
const env = {
  PLATFORM_PREVIEW: "true", SLACK_PREVIEW_RUNTIME_HANDLE: "pr-3613", MATRIX_INTERNAL_CLERK_ORG_ID: profile.internalOrganizationId,
  SLACK_APP_ID: "A123", SLACK_CLIENT_ID: "123.456", SLACK_CLIENT_SECRET: "c".repeat(32), SLACK_SIGNING_SECRET: "s".repeat(32),
  SLACK_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString("base64"), SLACK_PUBLIC_BASE_URL: origin,
  SLACK_PREVIEW_SHARED_WORKSPACE: JSON.stringify(profile),
};
describe("shared Slack Preview startup", () => {
  it("binds Slack to the exact tagged callback and keeps admin and employee actions separate", async () => {
    const instance = await KyselyPGlite.create();
    const kysely = new Kysely({ dialect: instance.dialect });
    let actor = a.actorId;
    let internalMember = true;
    const base = { db: { kysely } as never, platformSecret: "platform-fixture", platformJwtSecret: "jwt-fixture", startCleanup: false,
      clerkAuth: { extractToken: () => "fixture", verify: async () => ({ authenticated: true, userId: actor }) } as never,
      collaboration: { organizations: { projection: { reconcile: async () => ({verified:true}), isCurrentMember: async ({organizationId}: {organizationId:string}) =>
        organizationId === profile.organizationId || (organizationId === profile.internalOrganizationId && internalMember) },
        repository: { getMembership: async () => ({ state: "active", role: "org:admin" }) } } } as never };
    const app = await bootstrapPlatformSlack({ ...base, env });
    try {
      const start = (host = origin) => app.routes.request(host + "/api/slack/install", { method: "POST",
        headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ organizationId: profile.organizationId }) });
      expect((await start("https://other.example")).status).toBe(403);
      expect((await app.routes.request(origin+"/slack/install")).headers.get("Location")).toBe("https://app.matrix-os.com/vm/"+a.handle+"/slack/install");
      expect((await app.routes.request("https://other.example/slack/install")).status).toBe(403);
      for (const path of ["/api/slack/install","/api/slack/oauth/complete","/api/slack/link/complete"]) {
        const preflight = await app.routes.request(origin+path, {method:"OPTIONS",headers:{origin:"https://app.matrix-os.com",
          "access-control-request-method":"POST","access-control-request-headers":"authorization,content-type"}});
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.matrix-os.com");
      }
      const response = await start();
      expect(response.status).toBe(200);
      const consent = new URL((await response.json()).url);
      expect(consent.searchParams.get("team")).toBe(profile.teamId);
      expect(consent.searchParams.get("redirect_uri")).toBe(origin + "/api/slack/oauth/callback");
      expect(consent.searchParams.get("scope")?.split(",").sort()).toEqual(["chat:write","groups:history","groups:read","im:history"]);
      internalMember = false;
      expect((await start()).status).toBe(403);
      internalMember = true;
      actor = b.actorId;
      expect((await start()).status).toBe(403);
    } finally { await app.close(); await kysely.destroy(); }
  });
  it("fails closed instead of falling back to unrestricted installation on unsafe configurations", async () => {
    const instance = await KyselyPGlite.create();
    const kysely = new Kysely({ dialect: instance.dialect });
    try {
      for (const change of [
        { PLATFORM_PREVIEW: undefined, SLACK_PREVIEW_RUNTIME_HANDLE: undefined },
        { SLACK_PUBLIC_BASE_URL: origin.replace("3613","3482") }, { MATRIX_INTERNAL_CLERK_ORG_ID: "org_other" },
        { SLACK_PREVIEW_PRIVATE_CHANNEL: "{}" }, { SLACK_PREVIEW_THREAD_CONTEXT_GRANT: "{}" },
        ...[{...b,handle:"primary"},{...b,handle:a.handle},{...b,slackUserId:a.slackUserId},{...b,actorId:a.actorId},{...b,machineId:a.machineId}]
          .map(member => ({ SLACK_PREVIEW_SHARED_WORKSPACE: JSON.stringify({...profile,members:[a,member]}) })),
      ]) {
        const app = await bootstrapPlatformSlack({ env: { ...env,...change }, db: { kysely } as never,
          platformSecret: "fixture", platformJwtSecret: "fixture", startCleanup:false,
          clerkAuth: {} as never, collaboration: { organizations:{} } as never });
        try { expect((await app.routes.request(origin + "/slack/link")).status).toBe(503); }
        finally { await app.close(); }
      }
    } finally { await kysely.destroy(); }
  });
});

const reviewed = [a, b].map((member, i) => ({ ...member, home: {
  confirmedBundleVersion: "v2026.12.20-pr2275-123456789-1-abcdef0",
  publicIPv4: i ? "93.184.216.35" : "93.184.216.34", tlsSpkiSha256: (i ? "8" : "9").repeat(64),
  provisionedAt: new Date(Date.now() - 60_000).toISOString(),
} }));
const configFor = (members: unknown[]) => ({ ...env, SLACK_PREVIEW_SHARED_WORKSPACE: JSON.stringify({ ...profile, members }) });
const inventory = reviewed.map(({ home, actorId, handle, machineId }) => ({
  ...home, clerkUserId: actorId, handle, machineId, runtimeSlot: handle, sourcePr: 2275, substrate: "vps",
  activationState: "authorized", status: "running", deletedAt: null, provisioningClass: "private-preview", accessClerkUserIds: [],
}));

const projectTarget = {
  handle: "pr-4891",
  channelId: "C123", scopeId: "14f8835d-6408-4bff-82ec-50f99fe93104", machineId: "debc1234-bbbc-4199-9199-c0de12341111",
  publicIPv4: "93.184.216.36", tlsSpkiSha256: "7".repeat(64),
};
const projectEnv = (mentionTarget: unknown) => ({
  ...env, SLACK_PREVIEW_SHARED_WORKSPACE: JSON.stringify({ ...profile, members: reviewed, mentionTarget }),
});

it("pins one approved private channel to a separate collaboration computer, never an employee computer", () => {
  const load = (target: unknown) => loadSharedSlackPreview(projectEnv(target), env.SLACK_PREVIEW_RUNTIME_HANDLE);
  expect(load(projectTarget)?.mentionTarget).toMatchObject({ ...projectTarget, ownerId: a.actorId });
  for (const change of [{ machineId: b.machineId }, { channelId: "C999" }, { publicIPv4: reviewed[0].home.publicIPv4 },
    { tlsSpkiSha256: reviewed[1].home.tlsSpkiSha256 }, { publicIPv4: "127.0.0.1" }, { scopeId: "*" },
    { ownerId: b.actorId }, { handle: a.handle }, { handle: "main" }, { handle: "pr-3.other" }, { handle: undefined }]) {
    expect(() => load({ ...projectTarget, ...change })).toThrow();
  }
});

it("keeps one employee's home private even after replacement, expiry, suspension or access changes", () => {
  const home = inventory[0];
  expect(matchesSharedSlackHome(home, reviewed[0])).toBe(true);
  expect(matchesSharedSlackHome(home, reviewed[1])).toBe(false);
  expect(matchesSharedSlackHome(home, a)).toBe(false); // Installation and linking alone cannot enroll a Gateway.
  for (const change of [{machineId:b.machineId},{clerkUserId:b.actorId},{status:"suspended"},{activationState:"awaiting_billing"},
    {deletedAt:new Date().toISOString()},{sourcePr:3613},{confirmedBundleVersion:"v2026.12.20-pr2275-123456789-1-1234567"},
    {publicIPv4:inventory[1].publicIPv4},{substrate:"container"},{provisionedAt:new Date().toISOString()},
    {accessClerkUserIds:[b.actorId]},{provisionedAt:"2020-01-01T00:00:00Z"},{runtimeSlot:"primary"},{provisioningClass:"customer"}] as const) {
    expect(matchesSharedSlackHome({...home,...change}, reviewed[0])).toBe(false);
  }
  for (const delta of [-72 * 3_600_000, 3_600_000]) {
    const provisionedAt = new Date(Date.now() + delta).toISOString();
    expect(matchesSharedSlackHome({ ...home, provisionedAt }, { ...a, home: { ...reviewed[0].home, provisionedAt } })).toBe(false);
  }
});

it("requires matching reviewed PR builds and distinct, publicly routable, pinned VPS endpoints", () => {
  const load = (members: unknown[]) => loadSharedSlackPreview(configFor(members), env.SLACK_PREVIEW_RUNTIME_HANDLE);
  expect(load(reviewed)?.members).toEqual(reviewed);
  const [first, second] = reviewed;
  for (const change of [{ publicIPv4: first.home.publicIPv4 }, { tlsSpkiSha256: first.home.tlsSpkiSha256 },
    { tlsSpkiSha256: "" }, { confirmedBundleVersion: "v2026.12.20-pr3613-abcdef0" },
    { confirmedBundleVersion: "v2026.12.20-pr2275-0123456" },
    ...["127.0.0.1", "169.254.169.254", "10.1.2.3", "100.64.0.1", "192.0.2.1", "198.18.0.1", "203.0.113.1", "::1"]
      .map(publicIPv4 => ({ publicIPv4 }))]) {
    expect(() => load([first, { ...second, home: { ...second.home, ...change } }])).toThrow();
  }
});

describe("shared Slack Preview machine registration", () => {
  const platformSecret = "isolated-operator-fixture";
  const approved = configFor(reviewed);
  const transport = vi.fn<typeof fetch>();
  let db: PlatformDB;
  let app: Awaited<ReturnType<typeof bootstrapPlatformSlack>>;
  const link = ({ actorId, slackUserId }: typeof a) => sql`INSERT INTO slack_employee_links
    (app_id,team_id,slack_user_id,actor_id,organization_id,created_at)
    VALUES ('A123','T123',${slackUserId},${actorId},'org_fixture',now())`.execute(db.kysely);
  const source = (handle: string, token: string) => app.routes.request(origin + "/internal/slack/workspace-source", {
    method: "POST", body: "{}", headers: { "x-matrix-handle": handle, authorization: "Bearer " + token, "content-type": "application/json" },
  });
  const snapshot = (machines: unknown[] = inventory) => ({ checkedAt: new Date().toISOString(), installationGeneration: 1, machines });
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    transport.mockReset().mockRejectedValue(new Error("Unexpected external call"));
    app = await bootstrapPlatformSlack({ db, env: approved, platformSecret, platformJwtSecret: "jwt-fixture",
      startCleanup: false, clerkAuth: {} as never, fetchImpl: transport,
      collaboration: { organizations: { projection: { isCurrentMember: async () => true } } } as never });
    await sql`INSERT INTO slack_installations
      (app_id,team_id,organization_id,installed_by,bot_user_id,encrypted_bot_token,generation,state,updated_at)
      VALUES ('A123','T123','org_fixture','user_alpha','UBOT','existing-ciphertext',1,'active',now())`.execute(db.kysely);
    await link(a);
  });
  afterEach(async () => { try { await app?.close(); } finally { await destroyTestPlatformDb(db); } });

  it("uses only the registered Project home for signed mentions and reply authority, without opening employee reads", async () => {
    await app.close();
    const { scopeId, channelId, machineId, publicIPv4, handle } = projectTarget;
    const replyOrigin = origin.replace(env.SLACK_PREVIEW_RUNTIME_HANDLE, handle);
    const token = buildPlatformVerificationToken(handle, platformSecret);
    const { connection } = resolveSlackPlatform({ MATRIX_MACHINE_ID: machineId, MATRIX_HANDLE: handle, MATRIX_RUNTIME_SLOT: handle,
      MATRIX_PREVIEW_RUNTIME: "true", MATRIX_PREVIEW_PLATFORM_AUTH_TOKEN: token,
      MATRIX_SLACK_PLATFORM_TOKEN: token, MATRIX_SLACK_PLATFORM_URL: replyOrigin });
    expect(connection).toMatchObject({ handle, platformUrl: replyOrigin });
    const ownerId = a.actorId, organizationId = profile.organizationId;
    await insertUserMachine(db, { machineId, clerkUserId: ownerId, handle, runtimeSlot: handle, provisioningClass: "preview",
      status: "running", hetznerServerId: 321123, publicIPv4, imageVersion: "preview", serverType: "cpx22",
      provisionedAt: new Date().toISOString(), accessClerkUserIds: [] });
    const encrypted = encryptSlackToken("xoxb-local-fixture", env.SLACK_TOKEN_ENCRYPTION_KEY, "A123:T123");
    await sql`UPDATE slack_installations SET encrypted_bot_token=${encrypted}`.execute(db.kysely);
    const receive = vi.fn().mockResolvedValue(true);
    const home = createSlackBridgeRoutes({ ownerId, token, receive, authorizePublication: async () => true,
      authority: { authorize: async ({ action }) => ({
        ownerId, organizationId, actorId: ownerId, role: "owner", resourceKind: "project", scopeId, capability: action,
      }) as never } });
    let registered = machineId;
    let directoryReady = true;
    const published: URLSearchParams[] = [];
    transport.mockImplementation(async (url, init) => {
      const address = new URL(String(url));
      if (address.origin === "https://" + publicIPv4) return home.request(new Request(address, init));
      expect(address.origin).toBe("https://slack.com");
      if (address.pathname === "/api/conversations.info") return Response.json({ ok: true, channel: { id: channelId,
        name: "test", is_member: true, is_private: true, is_channel: true, is_ext_shared: false, is_archived: false } });
      if (address.pathname === "/api/conversations.members") return Response.json({ ok: true, members: [a.slackUserId] });
      expect(address.pathname).toBe("/api/chat.postMessage");
      published.push(init?.body as URLSearchParams);
      return Response.json({ ok: true, ts: "123.020" });
    });
    app = await bootstrapPlatformSlack({ db, env: projectEnv(projectTarget), platformSecret, platformJwtSecret: "jwt-fixture",
      startCleanup: false, fetchImpl: transport,
      clerkAuth: { extractToken: () => "fixture", verify: async () => ({ authenticated: true, userId: ownerId }) } as never,
      collaboration: { organizations: { projection: { reconcile: async () => ({ verified: true }), isCurrentMember: async () => true },
        repository: { getMembership: async () => ({ state: "active", role: "org:admin" }) } },
        repository: { getDirectoryRoute: async () => {
          if (!directoryReady) throw new Error("test outage");
          return { kind: "project", ownerId, organizationId, runtimeId: "vps:" + registered };
        } } } as never });
    expect((await app.routes.request(origin + "/api/slack/workspaces/T123/channels/C123", { method: "PUT",
      body: JSON.stringify({ scopeId, approvedOutput: true }), headers: { origin, "content-type": "application/json" } })).status).toBe(200);
    expect((await source(handle, token)).status).toBe(401);
    const ts = Math.floor(Date.now() / 1000);
    const event = { type: "message", user: a.slackUserId, channel: channelId, channel_type: "group",
      text: "<@UBOT> please check", ts: ts + ".0001" };
    const body = JSON.stringify({ type: "event_callback", api_app_id: "A123", team_id: "T123", event_id: "EvProject", event });
    const signature = createHmac("sha256", env.SLACK_SIGNING_SECRET).update("v0:" + ts + ":" + body).digest("hex");
    expect((await app.routes.request(origin + "/webhooks/slack/events", { method: "POST", body,
      headers: { "x-slack-request-timestamp": String(ts), "x-slack-signature": "v0=" + signature } })).status).toBe(200);
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ channelScopeId: scopeId, companyPublicationApproved: true }));
    const reply = (bearer: string, base = replyOrigin) => app.routes.request(base + "/internal/slack/replies", { method: "POST",
      body: JSON.stringify({ teamId: "T123", eventId: "EvProject", text: "ok" }),
      headers: { "x-matrix-handle": handle, authorization: "Bearer " + bearer, "content-type": "application/json" } });
    expect((await reply(token, origin)).status).toBe(403);
    expect((await app.routes.request(replyOrigin + "/webhooks/slack/events", { method: "POST" })).status).toBe(403);
    expect((await reply("0".repeat(64))).status).toBe(401);
    directoryReady = false;
    const unavailable = await reply(token);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: "reply_not_sent" });
    directoryReady = true;
    registered = b.machineId;
    expect((await reply(token)).status).toBe(401);
    expect(published).toHaveLength(0);
    registered = machineId;
    const client = createSlackOwnerClient({ ...connection!, fetchImpl: async (url, init) => app.routes.request(String(url), init) });
    expect(await client.sendReply({ envelope: receive.mock.calls[0][0], text: "ok" })).toEqual({ status: "sent", messageTs: "123.020" });
    expect(published.map(form => [form.get("channel"), form.get("thread_ts")])).toEqual([[channelId, event.ts]]);
  });

  it("rejects the ordinary handle bearer even on a matching Private Preview", async () => {
    await registerSlackPrivatePreviews(db.kysely, approved, snapshot([inventory[0]]), true);
    expect((await source(a.handle, buildPlatformVerificationToken(a.handle, platformSecret))).status).toBe(401);
  });

  it("stops authorizing the original Gateway when its registered TLS key changes", async () => {
    await registerSlackPrivatePreviews(db.kysely, approved, snapshot([inventory[0]]), true);
    const token = buildSharedSlackPreviewToken(reviewed[0], origin, platformSecret);
    expect((await source(a.handle, token)).status).toBe(200);
    await sql`UPDATE user_machines SET tls_spki_sha256=${"e".repeat(64)} WHERE machine_id=${a.machineId}`.execute(db.kysely);
    expect((await source(a.handle, token)).status).toBe(401);
    await expect(registerSlackPrivatePreviews(db.kysely, approved, snapshot([inventory[0]]), true)).rejects.toThrow();
  });

  it("checks both employees atomically, preserves the installation and isolates signed reads on the tagged Platform", async () => {
    const register = (machines: unknown[], apply = false) => registerSlackPrivatePreviews(db.kysely, approved, snapshot(machines), apply);
    await expect(register(inventory, true)).rejects.toThrow();
    expect(await getUserMachine(db, a.machineId)).toBeUndefined();
    await register([inventory[0]]);
    expect(await getUserMachine(db, a.machineId)).toBeUndefined();
    await register([inventory[0]], true);
    await link(b);
    await register(inventory, true);
    await register(inventory, true);
    const token = (index: number) => buildSharedSlackPreviewToken(reviewed[index], origin, platformSecret);
    for (const [index, member] of reviewed.entries()) {
      const machine = await getUserMachine(db, member.machineId);
      expect(machine).toMatchObject({ provisionedAt: member.home.provisionedAt, sourcePr: 2275, accessClerkUserIds: [],
        confirmedBundleVersion: member.home.confirmedBundleVersion, provisioningClass: "private-preview", runtimeSlot: member.handle });
      expect((await source(member.handle, token(1 - index))).status).toBe(401);
      expect(await (await source(member.handle, token(index))).json()).toMatchObject({ available: true, source: {
        ownerId: member.actorId, runtimeId: member.machineId, slackUserId: member.slackUserId, installationGeneration: 1,
      } });
    }
    await sql`UPDATE user_machines SET status='suspended' WHERE machine_id=${a.machineId}`.execute(db.kysely);
    await expect(register(inventory, true)).rejects.toThrow();
    expect((await source(a.handle, token(0))).status).toBe(401);
    expect((await source(b.handle, token(1))).status).toBe(200);
    expect((await sql`SELECT generation,encrypted_bot_token FROM slack_installations`.execute(db.kysely)).rows)
      .toEqual([{ generation: 1, encrypted_bot_token: "existing-ciphertext" }]);
  });

  it("signs deliveries for the registered private Gateways and keeps B available after A is removed", async () => {
    await link(b);
    await registerSlackPrivatePreviews(db.kysely, approved, snapshot(), true);
    const encrypted = encryptSlackToken("xoxb-local-fixture", env.SLACK_TOKEN_ENCRYPTION_KEY, "A123:T123");
    await sql`UPDATE slack_installations SET encrypted_bot_token=${encrypted}`.execute(db.kysely);
    const received: string[] = [];
    const homes = new Map<string, ReturnType<typeof createSlackBridgeRoutes>>();
    for (const [i, member] of reviewed.entries()) {
      const { actorId: ownerId, handle, machineId } = member;
      const { connection } = resolveSlackPlatform({
        MATRIX_PREVIEW_RUNTIME: "true", MATRIX_COLLABORATION_DISABLED: "1", MATRIX_USER_ID: ownerId, MATRIX_HANDLE: handle,
        MATRIX_RUNTIME_SLOT: handle, MATRIX_MACHINE_ID: machineId, MATRIX_SLACK_PLATFORM_URL: origin,
        MATRIX_SLACK_PRIVATE_PREVIEW_TARGET: JSON.stringify({ ownerId, machineId, handle, platformOrigin: origin }),
        MATRIX_SLACK_PLATFORM_TOKEN: buildSharedSlackPreviewToken(member, origin, platformSecret),
      });
      if (!connection) throw new Error("Slack transport unavailable");
      const client = createSlackOwnerClient({ ...connection, fetchImpl: async (url, init) => app.routes.fetch(new Request(url, init)) });
      const result = await client.discoverWorkspaceSource({}, AbortSignal.timeout(5000));
      if (!result.available) throw new Error("Slack discovery unavailable");
      const { channels, ...identity } = result.source;
      expect(channels).toEqual([]);
      expect(await client.registerWorkspaceSource({ source: identity, sourceId: String(i).repeat(64) }, AbortSignal.timeout(5000))).toBe(true);
      homes.set("https://" + member.home.publicIPv4, createSlackBridgeRoutes({ ownerId, token: connection.token,
        authority: { authorize: vi.fn() }, receive: vi.fn(),
        receiveRoutedSlack: async event => { received.push(handle + "/" + event.channelId); return true; },
      }));
    }
    transport.mockImplementation(async (url, init) => {
      const request = new Request(url, init);
      const target = new URL(request.url);
      if (target.origin === "https://slack.com") {
        const id = new URLSearchParams(await request.text()).get("channel")!;
        const member = reviewed[profile.channelIds.indexOf(id)];
        if (target.pathname === "/api/conversations.info") return Response.json({ ok: true, channel: { id, name: "preview",
          is_private: true, is_group: true, is_archived: false, is_ext_shared: false, is_member: true } });
        if (target.pathname === "/api/conversations.members") return Response.json({ ok: true, members: ["UBOT", member.slackUserId] });
        throw new Error("Unexpected provider request");
      }
      expect(init).toHaveProperty("dispatcher");
      return homes.get(target.origin)!.fetch(request);
    });
    const send = (i: number, eventId: string) => {
      const ts = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({ type: "event_callback", api_app_id: env.SLACK_APP_ID, team_id: profile.teamId, event_id: eventId,
        event: { type: "message", user: reviewed[i].slackUserId, channel: profile.channelIds[i], channel_type: "group",
          ts: ts + ".000001", text: "Local fixture" } });
      const signature = createHmac("sha256", env.SLACK_SIGNING_SECRET).update("v0:" + ts + ":" + body).digest("hex");
      return app.routes.request(origin + "/webhooks/slack/events", { method: "POST", body,
        headers: { "x-slack-request-timestamp": String(ts), "x-slack-signature": "v0=" + signature } });
    };
    expect((await send(0, "EvFirst")).status).toBe(200);
    expect((await send(1, "EvSecond")).status).toBe(200);
    expect(received).toEqual([a.handle + "/C123", b.handle + "/C456"]);
    await sql`UPDATE user_machines SET deleted_at=${new Date().toISOString()} WHERE machine_id=${a.machineId}`.execute(db.kysely);
    expect((await send(0, "EvStopped")).status).toBe(200);
    expect((await send(1, "EvSurvivor")).status).toBe(200);
    expect(received).toEqual([a.handle + "/C123", b.handle + "/C456", b.handle + "/C456"]);
  });

  it("refuses unreviewed inventory, a stale operator check, a different install, or takeover of a machine ID", async () => {
    const register = registerSlackPrivatePreviews;
    const one = snapshot([inventory[0]]);
    for (const change of [{ PLATFORM_PREVIEW: "false" }, { SLACK_APP_ID: "A999" }, { SLACK_PREVIEW_RUNTIME_HANDLE: "pr-2275" },
      { ...configFor([a]) }, { ...configFor([{ ...reviewed[0], slackUserId: "U999" }]) }]) {
      await expect(register(db.kysely, { ...approved, ...change }, one, true)).rejects.toThrow();
    }
    for (const change of [{ clerkUserId: b.actorId }, { machineId: b.machineId }, { publicIPv4: "93.184.216.37" },
      { tlsSpkiSha256: "1".repeat(64) }, { provisioningClass: "preview" }, { status: "suspended" }, { activationState: "awaiting_billing" },
      { sourcePr: 3613 }, { confirmedBundleVersion: "v2026.12.14-pr2275-1234567" }, { accessClerkUserIds: [b.actorId] },
      { deletedAt: new Date().toISOString() }, { provisionedAt: new Date().toISOString() }]) {
      await expect(register(db.kysely, approved, snapshot([{ ...inventory[0], ...change }]), true)).rejects.toThrow();
    }
    for (const change of [{ checkedAt: "2020-01-01T00:00:00Z" }, { installationGeneration: 2 }, { machines: [] },
      { machines: [inventory[0], inventory[0]] }]) {
      await expect(register(db.kysely, approved, { ...one, ...change }, true)).rejects.toThrow();
    }
    expect(await getUserMachine(db, a.machineId)).toBeUndefined();
    await insertUserMachine(db, { machineId: a.machineId, clerkUserId: b.actorId, handle: b.handle, status: "running",
      provisionedAt: inventory[0].provisionedAt, runtimeSlot: b.handle, sourcePr: 2275, provisioningClass: "private-preview",
      confirmedBundleVersion: inventory[0].confirmedBundleVersion });
    await expect(register(db.kysely, approved, one, true)).rejects.toThrow();
    expect((await getUserMachine(db, a.machineId))?.clerkUserId).toBe(b.actorId);
  });
});
