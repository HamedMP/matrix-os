import { createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { createSlackAppRoutes } from "../../packages/platform/src/slack/routes.js";
import { createSlackApp } from "../../packages/platform/src/slack/wiring.js";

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
