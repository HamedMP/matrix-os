import { createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { createSlackAppRoutes } from "../../packages/platform/src/slack/routes.js";
import { createSlackApp } from "../../packages/platform/src/slack/wiring.js";

import { createSlackApi, SLACK_SHARED_PREVIEW_BOT_SCOPES, SlackApiError } from "../../packages/platform/src/slack/api.js";

describe("shared Preview HTTP routes", () => {
  const clock = new Date("2026-12-14T10:00:00Z");
  const config = {
    appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32),
    tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://preview.example.test",
  };
  const teamId = "T123";
  const organizationId = "org_preview";
  const sharedPreview = {
    ownerId: "user_admin", organizationId, teamId, channelIds: ["C123", "G456"], slackUserIds: ["U123", "U456"],
    actorIdBySlackUserId: { U123: "user_admin", U456: "user_employee" },
  };
  const scopes = ["groups:history", "groups:read", "im:history", "chat:write"];
  let db: Kysely<SlackDatabase>;
  let app: Awaited<ReturnType<typeof createSlackApp>>;
  let actor: string;
  let member: boolean;
  const fetchImpl = vi.fn<typeof fetch>();
  const dispatchWorkspace = vi.fn();
  const dispatch = vi.fn();
  const auth = {
    resolveActor: async () => actor,
    authenticateRuntime: async () => ({ ownerId: actor, runtimeId: "runtime_" + actor }),
    requireOrgAdmin: async () => true,
    isCurrentMember: async () => member,
    authorizeChannelBinding: async () => true,
    resolveDestination: async () => ({ ownerId: actor, runtimeId: "runtime_" + actor }),
    dispatch, dispatchWorkspace,
  };
  const post = (path: string, data: unknown = {}, method = "POST") => app.routes.request(path, {
    method, body: JSON.stringify(data), headers: { "content-type": "application/json", origin: config.publicBaseUrl },
  });
  const source = async () => (await post("/internal/slack/workspace-source")).json();
  const dm = { type: "message", user: "U123", channel: "D123", channel_type: "im", text: "connect" };
  const message = { type: "message", user: "U456", channel: "C123", channel_type: "group", text: "marker" };
  function send(eventId: string, event: object, team = teamId, valid = true) {
    const ts = clock.getTime() / 1000;
    const body = JSON.stringify({ type: "event_callback", api_app_id: config.appId, team_id: team, event_id: eventId,
      event: { ts: ts + ".001", ...event } });
    const signature = createHmac("sha256", config.signingSecret).update(`v0:${ts}:${body}`).digest("hex");
    return app.routes.request("/webhooks/slack/events", { method: "POST", body,
      headers: { "x-slack-request-timestamp": String(ts), "x-slack-signature": "v0=" + (valid ? signature : "0".repeat(64)) } });
  }
  async function authorize() {
    const response = await post("/api/slack/install", { organizationId });
    return new URL((await response.json()).url);
  }
  async function install(team = teamId, installer = "U123") {
    const url = await authorize();
    fetchImpl.mockResolvedValueOnce(Response.json({ ok: true, app_id: config.appId, bot_user_id: "UBOT",
      team: { id: team }, token_type: "bot", access_token: "xoxb-fixture", scope: scopes.join(","), authed_user: { id: installer } }));
    return app.routes.request("/api/slack/oauth/callback?state=" + url.searchParams.get("state") + "&code=test");
  }
  async function challenge(id: string, user: string) {
    fetchImpl.mockResolvedValueOnce(Response.json({ ok: true, ts: "123.456" }));
    expect((await send(id, { ...dm, user, channel: "D" + user.slice(1) })).status).toBe(200);
    const last = fetchImpl.mock.calls.at(-1)!;
    expect(String(last[0])).toBe("https://slack.com/api/chat.postMessage");
    const body = last[1]?.body as URLSearchParams;
    expect(body.get("channel")).toBe("D" + user.slice(1));
    const link = new URL(body.get("text")!.split(" ").at(-1)!);
    expect(link.origin).toBe(config.publicBaseUrl);
    expect((await app.routes.request(link.pathname + link.search)).status).toBe(200);
    return { token: link.searchParams.get("token") };
  }
  beforeEach(async () => {
    vi.resetAllMocks();
    actor = sharedPreview.ownerId;
    member = true;
    const instance = await KyselyPGlite.create();
    db = new Kysely<SlackDatabase>({ dialect: instance.dialect });
    app = await createSlackApp({ ...auth, db, config, sharedPreview, fetchImpl, now: () => clock, startCleanup: false });
  });
  afterEach(async () => { await app.close(); await db.destroy(); });

  it("pins the installer, organization, team and minimal scopes without linking the installer", async () => {
    const url = await authorize();
    expect(url.searchParams.get("scope")?.split(",").sort()).toEqual([...scopes].sort());
    expect(url.searchParams.get("team")).toBe(teamId);
    expect((await post("/api/slack/install", { organizationId: "org_other" })).status).toBe(403);
    actor = "user_other";
    expect((await post("/api/slack/install", { organizationId })).status).toBe(403);
    actor = sharedPreview.ownerId;
    expect((await install("T999")).status).toBe(403);
    expect((await install(teamId, "U456")).status).toBe(403);
    expect((await install()).status).toBe(200);
    expect(await source()).toEqual({ available: false });
    const options = { ...auth, config, sharedPreview, api: app.api, repository: app.repository };
    expect(() => createSlackAppRoutes({ ...options, privatePreview: { ...sharedPreview, channelId: "C123" } })).toThrow(/Conflicting/);
    expect(() => createSlackAppRoutes({ ...options, devBrowserOAuth: true })).toThrow(/Conflicting/);
  });

  it("ignores all but signed connect DMs and approved private test events, even for linked employees", async () => {
    expect((await install()).status).toBe(200);
    expect((await send("EvBad", dm, teamId, false)).status).toBe(401);
    expect((await send("EvWrong", dm, "T999")).status).toBe(403);
    const token = await challenge("EvConnect", "U123");
    member = false;
    expect((await post("/api/slack/link/complete", token)).status).toBe(403);
    member = true;
    expect((await post("/api/slack/link/complete", token)).status).toBe(200);
    expect((await post("/api/slack/link/complete", token)).status).toBe(409);
    const { channels, ...identity } = (await source()).source;
    expect(channels).toEqual([]);
    expect(await (await post("/internal/slack/workspace-subscription", { source: identity, sourceId: "a".repeat(64) })).json()).toEqual({ available: true });
    fetchImpl.mockClear();
    const ignored = [{ ...dm, user: "U999" }, { ...dm, text: "hello" }, { ...dm, thread_ts: "123.456" },
      { ...message, type: "app_mention", user: "U123" }, { ...message, text: "<@UBOT> hello" }, { ...message, user: "U999" }, { ...message, channel: "C999" },
      { ...message, bot_id: "B123" }, { ...message, channel_type: "channel" }, { ...message, is_ext_shared: true }];
    for (const [i, event] of ignored.entries()) expect((await send("EvIgnore" + i, event)).status).toBe(200);
    for (const action of ["replies", "reactions"]) expect((await post("/internal/slack/" + action)).status).toBe(404);
    expect((await post("/api/slack/workspaces/T123/channels/C123", {}, "PUT")).status).toBe(404);
    expect(dispatch).not.toHaveBeenCalled();
    expect(dispatchWorkspace).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  const project = {
    channelId: "C123", scopeId: "14f8835d-6408-4bff-82ec-50f99fe93104",
    ownerId: sharedPreview.ownerId, machineId: "d112a53a-691e-4d61-860f-f8408ec02205",
  };
  const binding = { scopeId: project.scopeId, approvedOutput: true };
  const channelPath = "/api/slack/workspaces/T123/channels/C123";
  const mention = { ...message, user: "U123", text: "<@UBOT> check the sum", ts: "1797242400.001" };
  const runtime = { ownerId: project.ownerId, runtimeId: project.machineId };
  const publish = vi.fn();
  const replies: URLSearchParams[] = [];
  let present: boolean;
  async function prepareProject(onMemberLookup?: () => Promise<void>) {
    await app.close();
    dispatch.mockResolvedValue({ ownerId: runtime.ownerId });
    publish.mockResolvedValue(true);
    replies.length = 0;
    present = true;
    app = await createSlackApp({ ...auth, db, config, sharedPreview: { ...sharedPreview, mentionTarget: project },
      authenticateRuntime: async c => c.req.path === "/internal/slack/replies" ? runtime : auth.authenticateRuntime(),
      resolveDestination: async () => runtime, authorizeReply: publish,
      fetchImpl, now: () => clock, startCleanup: false });
    expect((await install()).status).toBe(200);
    expect((await post("/api/slack/link/complete", await challenge("EvConnect", "U123"))).status).toBe(200);
    fetchImpl.mockClear();
    fetchImpl.mockImplementation(async (url, init) => {
      const form = init?.body as URLSearchParams;
      expect(form.get("channel")).toBe("C123");
      switch (new URL(String(url)).pathname) {
        case "/api/conversations.info":
          return Response.json({ ok: true, channel: { id: "C123", name: "private-test", is_channel: true,
            is_member: true, is_private: true, is_archived: false, is_ext_shared: false } });
        case "/api/conversations.members":
          await onMemberLookup?.();
          return Response.json({ ok: true, members: present ? ["U123", "UBOT"] : ["UBOT"] });
        case "/api/chat.postMessage":
          replies.push(form);
          return Response.json({ ok: true, ts: "1797242401.00" + replies.length });
        default: throw new Error("Unexpected Slack request");
      }
    });
  }

  it("routes a private group mention and follow-up once each to the approved Project and the same Slack root", async () => {
    await prepareProject();
    expect((await post(channelPath, binding, "PUT")).status).toBe(200);
    const { channels, ...identity } = (await source()).source;
    expect(channels).toEqual([]);
    expect(await (await post("/internal/slack/workspace-subscription", {
      source: identity, sourceId: "a".repeat(64),
    })).json()).toEqual({ available: true });
    const followup = { ...mention, thread_ts: mention.ts, ts: "1797242400.215", blocks: [
      { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "user", user_id: "UBOT" }] }] },
    ] };
    for (const [eventId, event] of [["EvRoot", mention], ["EvFollowup", followup]] as const) {
      expect((await send(eventId, event)).status).toBe(200);
      expect((await send(eventId, event)).status).toBe(200);
      expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
        event: expect.objectContaining({ kind: "mention", eventId, ts: event.ts }),
        destination: expect.objectContaining({ ...runtime, scopeId: project.scopeId, channelId: "C123", threadTs: mention.ts }),
      }));
      const reply = { teamId, eventId, text: "Result <@U456> & <!here>" };
      expect((await post("/internal/slack/replies", { ...reply, threadTs: "111.001" })).status).toBe(422);
      expect((await post("/internal/slack/replies", reply)).status).toBe(200);
      expect((await post("/internal/slack/replies", reply)).status).toBe(200);
    }
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatchWorkspace).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ publication: { textDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } }));
    expect(replies).toHaveLength(2);
    for (const form of replies) {
      expect(form.get("thread_ts")).toBe(mention.ts);
      expect(form.get("channel")).toBe("C123");
      expect(form.get("text")).not.toContain("<@");
      expect(form.get("reply_broadcast")).toBeNull();
    }
    expect((await post("/internal/slack/reactions")).status).toBe(404);
    expect((await send("EvStatus", { ...mention, text: "An ordinary update." })).status).toBe(200);
    expect(dispatchWorkspace).toHaveBeenCalledOnce();
    expect(dispatchWorkspace.mock.calls[0]?.[0]).toMatchObject({ eventId: "EvStatus", ownerId: sharedPreview.ownerId });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(replies).toHaveLength(2);
  });

  it("keeps ordinary traffic, quoted mentions, Slack Connect, unlinked users and bot echoes out of the Project", async () => {
    await prepareProject();
    expect((await send("EvNoGrant", mention)).status).toBe(200);
    expect((await post(channelPath, { ...binding, scopeId: crypto.randomUUID() }, "PUT")).status).toBe(403);
    expect((await post(channelPath.replace("C123", "G456"), binding, "PUT")).status).toBe(403);
    actor = "user_employee";
    expect((await post(channelPath, binding, "PUT")).status).toBe(403);
    actor = sharedPreview.ownerId;
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await post(channelPath, binding, "PUT")).status).toBe(200);
    const ignored = [
      { text: "hello" }, { text: "> <@UBOT>" }, { text: "`<@UBOT>`" }, { text: "<@U456>" },
      { blocks: [{ type: "rich_text", elements: [{ type: "rich_text_quote", elements: [{ type: "user", user_id: "UBOT" }] }] }] },
      { blocks: null }, { type: "app_mention" }, { user: "U456" }, { user: "UBOT" }, { bot_id: "B123" },
      { bot_profile: {} }, { app_id: "A123" }, { hidden: true }, { channel: "G456" }, { channel_type: "channel" },
      { is_ext_shared: true }, { user_team: "T222" }, { subtype: "message_changed" },
    ];
    for (const [i, change] of ignored.entries()) {
      expect((await send("EvIgnored" + i, { ...mention, ...change })).status).toBe(200);
    }
    expect((await send("EvUnsigned", mention, teamId, false)).status).toBe(401);
    present = false;
    expect((await send("EvLeftChannel", mention)).status).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
    expect(replies).toHaveLength(0);
    for (const target of [{ channelId: "C123" }, { channelId: "C123", threadTs: "" },
      { channelId: "G456", threadTs: mention.ts }, { channelId: "D123", threadTs: mention.ts }]) {
      await expect(app.api.postMessage({ token: "test", text: "not authorized", ...target })).rejects.toThrow();
    }
  });

  it("rejects a binding replaced by another admin while Slack membership is being checked", async () => {
    await prepareProject(() => app.repository.saveChannelBinding({
      appId: config.appId, teamId, organizationId, scopeId: project.scopeId,
      channelId: project.channelId, approvedOutput: true, configuredBy: "user_employee",
    }));
    expect((await post(channelPath, binding, "PUT")).status).toBe(200);
    expect((await send("EvRebound", mention)).status).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rechecks channel membership, employee link and canonical authority before emitting a pending answer", async () => {
    await prepareProject();
    expect((await post(channelPath, binding, "PUT")).status).toBe(200);
    const eventId = "EvRevoke";
    expect((await send(eventId, mention)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledOnce();
    const reply = () => post("/internal/slack/replies", { teamId, eventId, text: "Answer" });
    present = false;
    expect((await reply()).status).toBe(403);
    present = true;
    publish.mockResolvedValueOnce(false);
    expect((await reply()).status).toBe(403);
    publish.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      expect((await post("/api/slack/workspaces/T123/link", {}, "DELETE")).status).toBe(204);
      return true;
    });
    expect((await reply()).status).toBe(403);
    expect((await send("EvRevoked", mention)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(replies).toHaveLength(0);
  });

  it("shares one installation while unlinking A leaves B subscribed and does not route by sender", async () => {
    expect((await install()).status).toBe(200);
    for (const [owner, user, key] of [["user_admin", "U123", "a"], ["user_employee", "U456", "b"]]) {
      actor = owner;
      expect((await post("/api/slack/link/complete", await challenge("Ev" + user, user))).status).toBe(200);
      const { channels, ...identity } = (await source()).source;
      expect(channels).toEqual([]);
      expect(identity).toMatchObject({ ownerId: owner, slackUserId: user, installationGeneration: 1 });
      const request = { source: identity, sourceId: key.repeat(64) };
      expect(await (await post("/internal/slack/workspace-subscription", request)).json()).toEqual({ available: true });
    }
    fetchImpl.mockImplementation(async (input, init) => {
      const id = (init!.body as URLSearchParams).get("channel");
      const isA = id === "C123";
      if (String(input).endsWith("/conversations.info")) return Response.json({ ok: true, channel: {
        id, name: isA ? "test-a" : "test-b", is_channel: true, is_private: true, is_member: true,
        is_archived: false, is_ext_shared: false, is_pending_ext_shared: false, is_shared: false, is_org_shared: false,
      } });
      expect(String(input)).toBe("https://slack.com/api/conversations.members");
      return Response.json({ ok: true, members: [isA ? "U123" : "U456"] });
    });
    const second = { ...message, channel: "G456", user: "U123" };
    expect((await send("EvA", message)).status).toBe(200);
    expect((await send("EvA", message)).status).toBe(200);
    expect((await send("EvB", second)).status).toBe(200);
    actor = sharedPreview.ownerId;
    expect((await post("/api/slack/workspaces/T123/link", {}, "DELETE")).status).toBe(204);
    expect(await source()).toEqual({ available: false });
    expect((await send("EvAfterA", message)).status).toBe(200);
    expect((await send("EvAfterB", second)).status).toBe(200);
    expect(dispatchWorkspace.mock.calls.map(([x]) => [x.ownerId, x.eventId])).toEqual([
      ["user_admin", "EvA"], ["user_employee", "EvB"], ["user_employee", "EvAfterB"],
    ]);
    expect(await app.repository.getInstallation(config.appId, teamId)).toMatchObject({ state: "active", generation: 1 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("stops resolving an existing employee and delivering to its runtime when the preview allowlist changes", async () => {
    expect((await install()).status).toBe(200);
    expect((await post("/api/slack/link/complete", await challenge("EvConnect", "U123"))).status).toBe(200);
    const { channels, ...identity } = (await source()).source;
    expect(channels).toEqual([]);
    const subscription = { source: identity, sourceId: "a".repeat(64) };
    expect(await (await post("/internal/slack/workspace-subscription", subscription)).json()).toEqual({ available: true });
    await app.close();
    app = await createSlackApp({ ...auth, db, config, sharedPreview: { ...sharedPreview, slackUserIds: ["U456"], actorIdBySlackUserId: { U456: "user_employee" } },
      fetchImpl, now: () => clock, startCleanup: false });
    fetchImpl.mockClear();
    expect(await source()).toEqual({ available: false });
    expect(await (await post("/internal/slack/workspace-subscription", subscription)).json()).toEqual({ available: false });
    expect((await send("EvStale", message)).status).toBe(200);
    expect(dispatchWorkspace).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not let the installer claim a second employee's challenge, even with a valid login and token", async () => {
    expect((await install()).status).toBe(200);
    const token = await challenge("EvEmployee", "U456");
    expect((await post("/api/slack/link/complete", token)).status).toBe(403);
    expect(await source()).toEqual({ available: false });
    actor = "user_employee";
    expect((await post("/api/slack/link/complete", token)).status).toBe(200);
    expect(await source()).toMatchObject({ available: true, source: { ownerId: actor, slackUserId: "U456" } });
    expect((await post("/api/slack/workspaces/T123", {}, "DELETE")).status).toBe(404);
    await app.close();
    app = await createSlackApp({ ...auth, db, config, sharedPreview: { ...sharedPreview,
      actorIdBySlackUserId: { U123: "user_admin", U456: "user_new" } }, fetchImpl, now: () => clock, startCleanup: false });
    expect(await source()).toEqual({ available: false });
  });

  it("returns the installer and each employee to their own authenticated Preview without the obsolete login host", async () => {
    await app.close();
    const members = [
      {actorId:"user_admin",slackUserId:"U123",handle:"pv-2275-11111111"},
      {actorId:"user_employee",slackUserId:"U456",handle:"pv-2275-22222222"},
    ];
    app = await createSlackApp({ ...auth, db, config, sharedPreview:{...sharedPreview, members}, fetchImpl, now: () => clock, startCleanup: false });
    const origin = 'https://app.matrix-os.com';
    const entry = origin + '/vm/' + members[0].handle + '/slack/install';
    const first = await app.routes.request('/slack/install?redirect_url=https://other.example');
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe(entry);
    const headers={origin,authorization:'Bearer test','content-type':'application/json'};
    const finish = (ticket:string) => app.routes.request('/api/slack/oauth/complete', {method:'POST',headers,body:JSON.stringify({ticket})});
    const request = await app.routes.request('/api/slack/install',{method:'POST',headers,body:JSON.stringify({organizationId})});
    expect(request.headers.get("access-control-allow-origin")).toBe(origin);
    const state=new URL((await request.json()).url).searchParams.get("state");
    const callback = await app.routes.request('/api/slack/oauth/callback?state='+state+'&code=privateCode',{headers:{accept:'text/html'}});
    const location = callback.headers.get('location')!;
    expect(location.startsWith(entry+'#ticket=')).toBe(true);
    expect(location).not.toContain('privateCode');
    const ticket = location.split('#ticket=')[1];
    actor='user_employee';
    expect((await finish(ticket)).status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalled();
    actor=sharedPreview.ownerId;
    fetchImpl.mockResolvedValueOnce(Response.json({ok:true,app_id:config.appId,bot_user_id:"UBOT",team:{id:teamId},
      token_type:"bot",access_token:"xoxb-fixture",scope:scopes.join(","),authed_user:{id:"U123"}}));
    expect((await finish(ticket)).status).toBe(200);
    fetchImpl.mockResolvedValueOnce(Response.json({ok:true,ts:"123.456"}));
    expect((await send("Ev222",{...dm,user:"U456",channel:"D456"})).status).toBe(200);
    const body=fetchImpl.mock.calls.at(-1)![1]!.body as URLSearchParams;
    const url=new URL(body.get("text")!.split(" ").at(-1)!);
    const link=await app.routes.request(url.pathname+url.search);
    const target=origin+'/vm/'+members[1].handle+'/slack/install#link='+url.searchParams.get('token');
    expect(link.headers.get("location")).toBe(target);
    const connect = (h:Record<string,string>) => app.routes.request('/api/slack/link/complete',{method:'POST',headers:h,body:JSON.stringify({token:url.searchParams.get('token')})});
    expect((await connect(headers)).status).toBe(403);
    actor="user_employee";
    expect((await connect({...headers,origin:'https://other.example'})).status).toBe(403);
    expect((await connect({...headers,cookie:'x=y'})).status).toBe(403);
    expect((await connect(headers)).status).toBe(200);
    expect((await connect(headers)).status).toBe(409);
  });
});

describe("shared Preview provider API", () => {
  const origin = "https://preview.example.com";
  const profile = { origin, channelIds: ["C123", "G456"] };
  const options = { clientId: "123.456", clientSecret: "fixture", sharedPreview: profile };
  const token = "xoxb-fixture";
  const credentials = {
    app_id: "A123", team: { id: "T123" }, bot_user_id: "U456", authed_user: { id: "U123" },
    access_token: token, token_type: "bot", scope: "groups:read,chat:write,im:history,groups:history",
  };
  const channel = {
    id: "C123", name: "test-a", is_private: true, is_member: true, is_channel: true, is_shared: false,
    is_ext_shared: false, is_archived: false,
  };
  const challenge = `Connect your Matrix account privately: ${origin}/slack/link?token=${"a".repeat(43)}`;

  function fixture(data: object) {
    const fetchImpl = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) => Response.json({ ok: true, ...data }));
    return { api: createSlackApi({ ...options, fetchImpl }), fetchImpl };
  }

  describe("shared Slack installation Preview", () => {
    it("requires a dedicated profile with private-channel candidates and a canonical HTTPS origin", () => {
      for (const sharedPreview of [{ origin, channelIds: [] }, { origin, channelIds: ["D123"] },
        { ...profile, origin: "http://preview.example.com" }, { ...profile, origin: origin + "/other" }]) {
        expect(() => createSlackApi({ ...options, sharedPreview })).toThrow();
      }
      for (const mixed of [{ readOnlyDev: { channelId: "C123" } }, { readOnlyPrivateChannel: "C123" }, { metadataChannels: ["C789"] }]) {
        expect(() => createSlackApi({ ...options, ...mixed })).toThrow();
      }
    });

    it("exchanges only the four requested bot scopes and keeps the installer identity", async () => {
      expect(SLACK_SHARED_PREVIEW_BOT_SCOPES).toEqual(["groups:history", "groups:read", "im:history", "chat:write"]);
      const { api } = fixture(credentials);
      await expect(api.exchangeCode({ code: "fixture", redirectUri: origin })).resolves.toEqual({
        appId: "A123", teamId: "T123", botUserId: "U456", botToken: token, slackUserId: "U123",
      });
    });

    it.each([
      { scope: credentials.scope + ",reactions:write" }, { scope: credentials.scope + ",groups:read" },
      { scope: "groups:read,groups:history" }, { access_token: "xoxp-fixture" }, { refresh_token: "refresh" },
      { authed_user: { id: "U123", access_token: "xoxp-fixture" } }, { authed_user: { id: "U123", scope: "users:read" } },
      { authed_user: { id: "U123", token_type: "user" } }, { authed_user: undefined },
    ])("rejects overbroad, missing or user credentials %#", async fields => {
      const { api } = fixture({ ...credentials, ...fields });
      await expect(api.exchangeCode({ code: "fixture", redirectUri: origin })).rejects.toThrow(SlackApiError);
    });

    it("allows the connect challenge in an unthreaded DM only, without unfurls", async () => {
      const { api, fetchImpl } = fixture({ ts: "123.456" });
      const input = { token, text: challenge, channelId: "D123" };
      for (const change of [
        { text: "hello" }, { text: challenge.replace(origin, origin + ".invalid") }, { text: challenge + "&extra=1" },
        { text: challenge.slice(0, -1) }, { text: challenge.replace("/link", "/other") },
        { channelId: "C123" }, { channelId: "G456" }, { threadTs: "123.456" },
      ]) await expect(api.postMessage({ ...input, ...change })).rejects.toThrow(SlackApiError);
      await expect(api.addReaction({ token, channelId: "C123", ts: "123.456", name: "eyes" })).rejects.toThrow(SlackApiError);
      expect(fetchImpl).not.toHaveBeenCalled();
      await expect(api.postMessage(input)).resolves.toEqual({ ts: "123.456" });
      expect(fetchImpl).toHaveBeenCalledOnce();
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe("https://slack.com/api/chat.postMessage");
      expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({
        channel: "D123", text: challenge, mrkdwn: "false", parse: "none", link_names: "false", unfurl_links: "false", unfurl_media: "false",
      });
    });

    it("blocks history, replies and unapproved channel metadata before any provider calls", async () => {
      const { api, fetchImpl } = fixture({});
      for (const channelId of ["C123", "G456", "C789", "D123"]) {
        await expect(api.history({ token, channelId })).rejects.toThrow(SlackApiError);
        await expect(api.replies({ token, channelId, ts: "123.456" })).rejects.toThrow(SlackApiError);
      }
      for (const channelId of ["C789", "D123"]) {
        await expect(api.conversationInfo({ token, channelId })).rejects.toThrow(SlackApiError);
        await expect(api.hasChannelMember!({ token, channelId, userId: "U123" })).rejects.toThrow(SlackApiError);
      }
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("lists only approved private channels, checks their membership and exposes only the approved labels", async () => {
      const other = { ...channel, id: "G456", name: "test-b", is_channel: false, is_group: true };
      const { api, fetchImpl } = fixture({ channels: [channel, other, { ...channel, id: "C789" }], channel: other, members: ["U123"] });
      await expect(api.listWorkspaceChannels!({ token, signal: AbortSignal.timeout(1_000) })).resolves.toEqual({
        channels: [{ id: "C123", name: "test-a" }, { id: "G456", name: "test-b" }],
      });
      expect(new URL(String(fetchImpl.mock.calls[0]![0])).searchParams.get("types")).toBe("private_channel");
      await expect(api.conversationInfo({ token, channelId: "G456" })).resolves.toMatchObject({
        canAccess: true, workspaceChannel: { id: "G456", name: "test-b" },
      });
      await expect(api.hasChannelMember!({ token, channelId: "G456", userId: "U123" })).resolves.toBe(true);
    });

    it.each([
      { is_private: false }, { is_private: undefined }, { is_shared: true }, { is_org_shared: true },
      { is_ext_shared: true }, { is_ext_shared: undefined }, { is_pending_ext_shared: true },
      { pending_connected_team_ids: ["T123"] }, { is_archived: true }, { is_member: false }, { is_mpim: true },
    ])("withholds metadata and membership if channel status changes %#", async fields => {
      const invalid = { ...channel, ...fields };
      const { api, fetchImpl } = fixture({ channels: [invalid], channel: invalid, members: ["U123"] });
      await expect(api.listWorkspaceChannels!({ token, signal: AbortSignal.timeout(1_000) })).resolves.toEqual({ channels: [] });
      await expect(api.conversationInfo({ token, channelId: "C123" })).resolves.toEqual({
        canAccess: false, isExternalShared: expect.any(Boolean),
      });
      await expect(api.hasChannelMember!({ token, channelId: "C123", userId: "U123" })).resolves.toBe(false);
      expect(fetchImpl.mock.calls.some(([url]) => String(url).includes("conversations.members"))).toBe(false);
    });
  });
});
