import { afterEach, describe, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { CoreToolService } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/discord/oauth";
const redirectUri = origin + prefix + servicePath + "/callback";
const issuer = "https://discord.com";
const discordUser = "123456789012345678";
const guild = "223456789012345678";
const visible = "323456789012345678";
const hidden = "423456789012345678";
const role = "523456789012345678";
const bot = "623456789012345678";
const privateThread = "723456789012345678";
const accessToken = "fixture-user-token";
const botToken = "fixture-bot-token";
const refreshToken = "fixture-refresh-token";

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_discord", handle: "discord-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "discord-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_discord", handle: "discord-other", displayName: "Other",
    email: "other@example.test", containerId: "discord-other" })).id;
  let actor = owner;
  let member = true;
  let canSend = true;
  let visibleHistory = true;
  let isRetired = false;
  let botApplication = bot;
  let onSend: (() => void) | undefined;
  let currentAccess = accessToken;
  let currentRefresh = refreshToken;
  let identityStatus = 200;
  let identitySubject = discordUser;
  let onIdentityCheck: (() => Promise<void>) | undefined;
  const refreshInputs: string[] = [];
  const sendCalls: unknown[] = [];
  const guilds = [{ id: guild, name: "Test guild", owner: false, permissions: "68608", features: [] }];
  const channels = [{ id: visible, guild_id: guild, type: 0, name: "visible", permission_overwrites: [] },
    { id: hidden, guild_id: guild, type: 0, name: "secret", permission_overwrites: [
      { id: role, type: 0, allow: "1024", deny: "0" },
      { id: discordUser, type: 1, allow: "0", deny: "1024" },
    ] }];
  const messages = [{ id: "823456789012345678", channel_id: visible, content: "Hi" }];
  const provider = vi.fn<typeof fetch>(async (url, init) => {
    const { origin: host, pathname, searchParams } = new URL(String(url));
    expect(host).toBe(issuer);
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const auth = new Headers(init?.headers).get("authorization");
    const isUser = auth === `Bearer ${currentAccess}`;
    const isBot = auth === `Bot ${botToken}`;
    switch (pathname.replace("/api/v10", "")) {
      case "/oauth2/token": {
        expect(init?.method).toBe("POST");
        const form = init?.body as URLSearchParams;
        if (form.get("grant_type") === "refresh_token") {
          const submitted = form.get("refresh_token") ?? "";
          refreshInputs.push(submitted);
          if (submitted !== currentRefresh) return Response.json({ error: "invalid_grant" }, { status: 400 });
          const suffix = refreshInputs.length === 1 ? "" : `-${refreshInputs.length}`;
          currentAccess = `replacement-user-token${suffix}`;
          currentRefresh = `replacement-refresh-token${suffix}`;
        } else {
          expect(form.get("grant_type")).toBe("authorization_code");
          expect(form.get("code")).toBe("fixture-code");
          expect(form.get("redirect_uri")).toBe(redirectUri);
          expect(form.get("code_verifier")).toMatch(/^[a-zA-Z0-9_-]{43}$/);
        }
        return Response.json({ token_type: "Bearer", access_token: currentAccess, refresh_token: currentRefresh,
          expires_in: 3600, scope: "identify guilds guilds.members.read" });
      }
      case "/oauth2/token/revoke": {
        expect(init?.method).toBe("POST");
        expect((init?.body as URLSearchParams).get("token")).toBe(currentRefresh);
        return new Response(null, { status: 200 });
      }
      case "/applications/@me":
        expect(isBot).toBe(true);
        return Response.json({ id: botApplication });
      case "/users/@me":
        await onIdentityCheck?.();
        expect(isUser).toBe(true);
        return identityStatus === 200
          ? Response.json({ id: identitySubject, username: "test-owner", global_name: "Test Owner" })
          : Response.json({}, { status: identityStatus });
      case "/users/@me/guilds":
        expect(isUser).toBe(true);
        expect(searchParams.get("limit")).toBe("15");
        return Response.json(guilds);
      case `/users/@me/guilds/${guild}/member`:
        expect(isUser).toBe(true);
        return member ? Response.json({ user: { id: discordUser }, roles: [role], pending: false })
          : Response.json({}, { status: 404 });
      case `/guilds/${guild}/permissions/member/${discordUser}`:
        expect(isBot).toBe(true);
        return Response.json({ permissions: "68608" });
      case `/guilds/${guild}/channels`:
        expect(isBot).toBe(true);
        return Response.json(channels);
      case `/channels/${privateThread}`:
        expect(isBot).toBe(true);
        return Response.json({ id: privateThread, guild_id: guild, type: 12, parent_id: visible });
      case `/channels/${visible}`:
        expect(isBot).toBe(true);
        return Response.json(channels[0]);
      case `/channels/${visible}/permissions/member/${discordUser}`:
      case `/channels/${privateThread}/permissions/member/${discordUser}`:
        expect(isBot).toBe(true);
        return Response.json({ permissions: String(1024 + (canSend ? 2048 : 0) + (visibleHistory ? 65536 : 0)) });
      case `/channels/${privateThread}/thread-members/${discordUser}`:
        expect(isBot).toBe(true);
        return Response.json({}, { status: 404 });
      case `/channels/${visible}/messages`:
        expect(isBot).toBe(true);
        if (init?.method === "POST") {
          sendCalls.push(JSON.parse(String(init.body)));
          onSend?.();
          return Response.json({ id: messages[0]!.id, channel_id: visible, author: { id: bot, bot: true }, content: "Hi" });
        }
        expect(searchParams.get("before")).toBe("823456789012345679");
        expect(searchParams.get("limit")).toBe("4");
        return Response.json(messages);
      default:
        throw new Error(`Unexpected fixture endpoint: ${pathname}`);
    }
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + "/api/integrations/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    discord: { clientId: bot, clientSecret: "fixture-discord-secret", botToken, redirectUri,
      encryptionKey: Buffer.alloc(32, 32).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "discord",
    isLegacyRetired: async (id, service) => id === owner && service === "discord" && isRetired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown, signal?: AbortSignal) => app.request(path, { method, signal,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const core = createCoreConnectedApps({ db, googleWorkspace: configured.runtime, pipedream });
  return { app, request, core, provider, owner, other, db, sendCalls, guilds, channels, messages, refreshInputs,
    setActor: (id: string) => { actor = id; }, setMember: (yes: boolean) => { member = yes; },
    setCanSend: (yes: boolean) => { canSend = yes; }, setHistory: (yes: boolean) => { visibleHistory = yes; },
    setBotApplication: (id: string) => { botApplication = id; },
    setIdentityStatus: (status: number) => { identityStatus = status; },
    duringIdentityCheck: (check: () => Promise<void>) => { onIdentityCheck = check; },
    setIdentitySubject: (id: string) => { identitySubject = id; },
    disconnectCallerOnSend: (disconnect: () => void) => { onSend = disconnect; },
    retire: () => { isRetired = true; }, close: async () => { await configured.close(); await db.destroy(); } };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "discord", label: "Work" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  const browser = await f.app.request(launch.pathname.slice(prefix.length) + launch.search);
  expect(browser.status).toBe(302);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const callback = servicePath + "/callback" + launch.search + "&code=fixture-code&iss=" + encodeURIComponent(issuer);
  expect((await f.app.request(callback, { headers: { cookie } })).status).toBe(200);
  return (await f.db.listConnectedServices(f.owner)).find(row => row.pipedream_account_id.startsWith("matrix_discord_"))!;
}

describe("Matrix Discord Connect Apps", () => {
  it("binds browser consent to the owner and filters bot actions by the linked member's permissions", async () => {
    const f = await fixture();
    try {
      const connected = await f.request("/connect", "POST", { service: "discord", label: "Work" });
      expect(connected.status).toBe(200);
      const { url } = await connected.json();
      expect(isMatrixOAuthAuthorizeUrl(url, "discord", origin)).toBe(true);
      const launch = new URL(url);
      const authorize = launch.pathname.slice(prefix.length) + launch.search;
      f.setActor(f.other);
      expect((await f.app.request(authorize)).status).toBe(403);
      f.setActor(f.owner);
      const browser = await f.app.request(authorize);
      expect(browser.status).toBe(302);
      const consent = new URL(browser.headers.get("location")!);
      expect(consent.origin + consent.pathname).toBe(issuer + "/oauth2/authorize");
      expect(consent.searchParams.get("scope")).toBe("identify guilds guilds.members.read");
      expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
      const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
      const callback = servicePath + "/callback" + launch.search + "&code=fixture-code";
      expect((await f.app.request(callback + "&iss=https://wrong.example", { headers: { cookie } })).status).toBe(400);
      expect(f.provider).not.toHaveBeenCalled();
      expect((await f.app.request(callback + "&iss=" + encodeURIComponent(issuer), { headers: { cookie } })).status).toBe(200);
      expect((await f.app.request(callback + "&iss=" + encodeURIComponent(issuer), { headers: { cookie } })).status).toBe(400);
      const [row] = await f.db.listConnectedServices(f.owner);
      expect(row).toMatchObject({ account_label: "Work", account_email: null, service: "discord" });
      expect((await f.db.getUserById(f.owner))?.pipedream_external_id).toBeNull();

      const call = (action: string, params: Record<string, unknown>, path = "/read-call") => f.request(path, "POST",
        { service: "discord", action, connectionId: row!.id, label: "Work", params });
      f.setActor(f.other);
      expect((await call("list_servers", { limit: 15 })).ok).toBe(false);
      f.setActor(f.owner);
      expect(await (await call("list_servers", { limit: 15 })).json()).toMatchObject({ data: f.guilds });
      f.setBotApplication("923456789012345678");
      expect((await call("list_channels", { serverId: guild })).status).toBe(403);
      f.setBotApplication(bot);
      expect(await (await call("list_channels", { serverId: guild })).json()).toMatchObject({ data: [f.channels[0]] });
      const readArgs = { channelId: visible, limit: 4, before: "823456789012345679" };
      expect(await (await call("list_messages", readArgs)).json()).toMatchObject({ data: f.messages });
      f.setHistory(false);
      expect((await call("list_messages", readArgs)).status).toBe(403);
      f.setHistory(true);
      expect((await call("list_messages", { ...readArgs, channelId: privateThread })).status).toBe(403);
      f.setMember(false);
      expect((await call("list_channels", { serverId: guild })).status).toBe(403);
      f.setMember(true);
      const send = { channelId: visible, content: "Hi" };
      expect((await call("send_message", send)).status).toBe(403);
      f.setCanSend(false);
      expect((await call("send_message", send, "/call")).status).toBe(403);
      expect(f.sendCalls).toEqual([]);
      f.setCanSend(true);
      const delivery = new AbortController();
      f.disconnectCallerOnSend(() => delivery.abort());
      expect(await (await f.request("/call", "POST", { service: "discord", action: "send_message",
        connectionId: row!.id, label: "Work", params: send }, delivery.signal)).json()).toMatchObject({ data: { author: { bot: true } } });
      expect(delivery.signal.aborted).toBe(true);
      expect(f.sendCalls).toEqual([{ content: "Hi", allowed_mentions: { parse: [] } }]);
      expect((await f.request(`/${row!.id}`, "DELETE")).status).toBe(200);
      for (const [, init] of f.provider.mock.calls) {
        expect(new Headers(init?.headers).get("user-agent"))
          .toEqual(expect.stringMatching(/^DiscordBot \(https:\/\/[^\s,]+, \d+\.\d+\.\d+[^)]*\)$/));
      }
      expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("preserves exact binding across rotating refresh and allows cleanup after legacy retirement", async () => {
    const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("fixture unavailable")).mockResolvedValueOnce(undefined);
    const proxyGet = vi.fn(async () => [{ id: guild }]);
    const f = await fixture({ revokeAccount, proxyGet, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
    try {
      await f.db.updatePipedreamExternalId(f.owner, "pipedream-fixture-user");
      const legacy = await f.db.connectService({ userId: f.owner, service: "discord",
        pipedreamAccountId: "pipedream-fixture-discord", accountLabel: "Work", scopes: [] });
      const direct = await connect(f);
      const call = (connectionId: string) => f.request("/call", "POST", { service: "discord", action: "list_servers",
        connectionId, label: "Work", params: { limit: 15 } });
      expect((await call(legacy.id)).status).toBe(200);
      expect(proxyGet).toHaveBeenCalledOnce();
      f.retire();
      expect((await call(legacy.id)).status).toBe(409);
      expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
      expect((await f.db.getConnectedService(direct.id))?.status).toBe("active");
      expect(await (await call(direct.id)).json()).toMatchObject({ data: f.guilds });
      expect(new Headers(f.provider.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer replacement-user-token");
      expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
      expect((await f.db.getConnectedService(legacy.id))?.status).toBe("active");
      expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
      expect(revokeAccount.mock.calls).toEqual([["pipedream-fixture-discord"], ["pipedream-fixture-discord"]]);
      expect(proxyGet).toHaveBeenCalledOnce();
      expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
      expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it.each([false, true])("retries verified identity using the saved rotation when its access token expired=%s", async expired => {
    let instant = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => instant);
    const f = await fixture();
    try {
      const direct = await connect(f);
      const refresh = () => f.request(`/${direct.id}/refresh`, "POST");
      const call = () => f.request("/call", "POST", { service: "discord", action: "list_servers",
        connectionId: direct.id, label: "Work", params: { limit: 15 } });

      f.setIdentityStatus(503);
      expect((await refresh()).status).toBe(502);
      expect(f.refreshInputs).toEqual([refreshToken]);
      expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
      expect((await call()).ok).toBe(false);
      expect(f.provider.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith("/users/@me/guilds"))).toBe(false);

      if (expired) instant += 3_600_000;
      f.setIdentityStatus(200);
      const [retry] = await (await f.request("/", "GET")).json();
      expect(retry).toMatchObject({ id: direct.id, service: "discord", status: "expired", refresh_pending: true });
      const resumed = await f.request(`/${retry.id}/refresh`, "POST");
      expect(resumed.status).toBe(200);
      expect(f.refreshInputs).toEqual(expired ? [refreshToken, "replacement-refresh-token"] : [refreshToken]);
      expect((await f.db.getConnectedService(direct.id))?.status).toBe("active");
      expect(await (await f.request("/", "GET")).json()).toMatchObject([{ id: direct.id, status: "active" }]);
      expect((await f.core.list(f.owner)).map(app => app.connectionId)).toEqual([direct.id]);
      expect(await (await f.request("/read-call", "POST", { service: "discord", action: "list_servers",
        label: "Work", params: { limit: 15 } })).json()).toMatchObject({ data: f.guilds });
      expect(new Headers(f.provider.mock.lastCall?.[1]?.headers).get("authorization"))
        .toBe(expired ? "Bearer replacement-user-token-2" : "Bearer replacement-user-token");
    } finally {
      await f.close();
      clock.mockRestore();
    }
  });

  it("shows interrupted verification only to its owner for recovery or disconnect, never as a callable grant", async () => {
    const f = await fixture();
    try {
      const direct = await connect(f);
      f.setIdentityStatus(503);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(502);
      f.provider.mockClear();
      expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
      expect(await f.core.list(f.owner)).toEqual([]);
      f.setActor(f.other);
      expect(await (await f.request("/", "GET")).json()).toEqual([]);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(403);
      expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(403);
      f.setActor(f.owner);
      const listed = await (await f.request("/", "GET")).json();
      expect(listed).toMatchObject([{ id: direct.id, account_label: "Work", status: "expired", refresh_pending: true }]);
      expect(JSON.stringify(listed)).not.toMatch(/token|encrypted|pipedream_account_id|subject|revision|user_id/);
      expect((await (await f.request("/sync", "POST")).json()).services).toEqual(listed);
      expect((await f.request("/read-call", "POST", { service: "discord", action: "list_servers",
        connectionId: listed[0].id, label: "Work", params: { limit: 15 } })).ok).toBe(false);
      expect(f.provider).not.toHaveBeenCalled();
      expect((await f.request(`/${listed[0].id}`, "DELETE")).status).toBe(200);
      expect(f.provider).toHaveBeenCalledOnce();
      expect((await f.request(`/${listed[0].id}/refresh`, "POST")).status).toBe(404);
      expect(await (await f.request("/", "GET")).json()).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it.each(["mismatch", "revoked"])("never activates an interrupted rotation after %s", async reason => {
    const f = await fixture();
    try {
      const direct = await connect(f);
      f.setIdentityStatus(503);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(502);
      const [retry] = await (await f.request("/", "GET")).json();
      expect(retry).toMatchObject({ id: direct.id, status: "expired", refresh_pending: true });
      f.setIdentityStatus(reason === "revoked" ? 401 : 200);
      if (reason === "mismatch") f.setIdentitySubject(guild);
      expect((await f.request(`/${retry.id}/refresh`, "POST")).status).toBe(409);
      f.setIdentityStatus(200);
      f.setIdentitySubject(discordUser);
      const [failed] = await (await f.request("/", "GET")).json();
      expect(failed).toMatchObject({ id: direct.id, status: "expired" });
      expect(failed.refresh_pending).toBeUndefined();
      expect((await f.request(`/${retry.id}/refresh`, "POST")).status).toBe(409);
      expect(await f.core.list(f.owner)).toEqual([]);
      expect((await f.request("/call", "POST", { service: "discord", action: "list_servers",
        connectionId: direct.id, label: "Work", params: { limit: 15 } })).ok).toBe(false);
      expect(f.provider.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith("/users/@me/guilds"))).toBe(false);
    } finally {
      await f.close();
    }
  });

  it.each(["expiry", "revocation"])("does not activate an interrupted rotation after %s during verification", async event => {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const f = await fixture();
    try {
      const direct = await connect(f);
      f.setIdentityStatus(503);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(502);
      f.setIdentityStatus(200);
      f.duringIdentityCheck(async () => {
        if (event === "expiry") now += 3_600_000;
        else await f.db.disconnectService(direct.id);
      });
      expect((await f.request(`/${direct.id}/refresh`, "POST")).ok).toBe(false);
      expect((await f.db.getConnectedService(direct.id))?.status).toBe(event === "expiry" ? "expired" : "revoked");
      expect(await f.core.list(f.owner)).toEqual([]);
      if (event === "revocation") expect(await (await f.request("/", "GET")).json()).toEqual([]);
    } finally {
      await f.close();
      clock.mockRestore();
    }
  });

  it.each(["revoking", "rotated", "unbound", "after commit"])("blocks a Discord send without the preflight grant during approval consumption (%s)", async phase => {
    const f = await fixture();
    try {
      const direct = await connect(f);
      const core = new CoreToolService({ apps: f.core, approvals: f.db,
        broker: { list: async () => [], describe: vi.fn(), callSelectedTool: vi.fn() } });
      const caller = { userId: f.owner, actorId: "user_discord", entryPoint: "external_mcp" as const, externalClientId: "test-client" };
      const service = (await core.serviceSlugs(f.owner)).get(direct.id)!;
      const write = { service, tool: "send_message", arguments: { channelId: visible, content: "Approved text" } };
      const pending = await core.callTool(caller, write);
      if (pending.status !== "pending_approval") throw new Error("Approval was not requested");
      const { approvalId } = pending;
      expect(await f.db.decideExternalCustomMcpToolApproval({ userId: f.owner, approvalId, decision: "approve" }))
        .toEqual({ status: "approved" });
      const store = f.db.googleWorkspaceStore!;
      const original = await store.getGrant(f.owner, "discord", direct.id);
      const consume = f.db.consumeExternalIntegrationToolApproval.bind(f.db);
      // Pause approval consumption after Discord permissions have been checked.
      const consumption = vi.spyOn(f.db, "consumeExternalIntegrationToolApproval").mockImplementationOnce(async input => {
        if (phase === "unbound") return consume({ ...input, discordGrantRevision: undefined });
        const committed = phase === "after commit" ? await consume(input) : undefined;
        if (phase === "rotated") await f.request(`/${direct.id}/refresh`, "POST");
        else await store.beginRevoke(f.owner, "discord", direct.id, original!.revision);
        return committed ?? consume(input);
      });
      await expect(core.callTool(caller, { ...write, approvalId })).rejects.toBeDefined();
      expect(consumption).toHaveBeenCalledOnce();
      const changed = await store.getGrant(f.owner, "discord", direct.id);
      expect(changed).toMatchObject({ status: "active", revoking: phase === "revoking" || phase === "after commit" });
      if (phase !== "unbound") expect(changed!.revision).not.toBe(original!.revision);
      expect(f.sendCalls).toEqual([]);
      expect((await core.getApproval(caller, approvalId)).status).toBe(phase === "after commit" ? "consumed" : "approved");
    } finally {
      await f.close();
    }
  });

  it("refuses a direct Core bot send without the approval consumption callback", async () => {
    const f = await fixture();
    try {
      const direct = await connect(f);
      f.provider.mockClear();
      await expect(f.core.call({ userId: f.owner, connectionId: direct.id, action: "send_message",
        arguments: { channelId: visible, content: "Unapproved" }, signal: new AbortController().signal }))
        .rejects.toMatchObject({ code: "forbidden" });
      expect(f.provider).not.toHaveBeenCalled();
      expect(f.sendCalls).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("keeps rotations for a different Discord identity unavailable to actions", async () => {
    const f = await fixture();
    try {
      const direct = await connect(f);
      f.setIdentitySubject(guild);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
      expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
      f.setIdentitySubject(discordUser);
      expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
      expect((await f.request("/call", "POST", { service: "discord", action: "list_servers",
        connectionId: direct.id, label: "Work", params: { limit: 15 } })).ok).toBe(false);
      expect(f.refreshInputs).toEqual([refreshToken]);
      expect(f.provider.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith("/users/@me/guilds"))).toBe(false);
    } finally {
      await f.close();
    }
  });

});
