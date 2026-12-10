import { describe, it, expect, vi } from "vitest";
import { createSlackBridgeRoutes } from "../../packages/gateway/src/startup/slack-bridge.js";
import { signSlackBridgeRequest, signSlackContextSource, SLACK_CONTEXT_SOURCE_HEADER, SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER } from "../../packages/contracts/src/slack-bridge.js";
import { createSlackHomeTransport } from "../../packages/platform/src/slack-home-transport.js";
import { createHmac } from "node:crypto";
import {Hono} from "hono";
import {authMiddleware} from "../../packages/gateway/src/auth.js";

const token = "a".repeat(64);
const ownerId = "user_host";
const scopeId = "b8205675-a985-462c-a1be-5167adb5f6aa";
const now = () => new Date("2026-09-30T10:00:00Z");
function setup(publication?: (input: unknown) => Promise<boolean>) {
  const receive = vi.fn().mockResolvedValue(undefined);
  const authorize = vi.fn().mockImplementation(async ({scopeId,actorId,action}) => ({scopeId,actorId,ownerId,
    organizationId: "org_company", resourceKind: "project", resourceId: "project_company", role:"owner", capability:action}));
  const app = createSlackBridgeRoutes({ownerId,token,receive,authority:{authorize},now,authorizePublication:publication});
  return {app,receive,authorize};
}
async function request(path: string, data: unknown, secret = token) {
  const body = JSON.stringify(data);
  return {method:"POST",body,headers:{"content-type":"application/json",
    ...await signSlackBridgeRequest({token:secret,path,body,now:now()})}};
}
describe("owner Slack bridge", () => {
  it("extracts only authenticated source extensions from the real platform transport", async () => {
    const source = { version: 1 as const, ownerMention: false, textDigest: "c".repeat(64), proof: "e".repeat(64) };
    const envelope = { ownerId, botId: "bot_12345678", chatId: "chat_private", runtimeId: "runtime_preview",
      grantId: "d".repeat(64), event: { eventId: "Ev123", appId: "A123", teamId: "T123", userId: "U456",
        channelId: "C123", ts: "1795000000.000001", threadTs: "1795000000.000001", text: "ordinary source" }, source };
    const receiveContext = vi.fn().mockResolvedValue(true);
    const bridge = createSlackBridgeRoutes({ ownerId, token, receive: vi.fn(), receiveContext, authority: { authorize: vi.fn() } });
    const home = createSlackHomeTransport({ fetchImpl: (url, init) => Promise.resolve(bridge.fetch(new Request(url, init))) });
    const controller = new AbortController();
    expect(await home({ ownerId, origin: "https://192.0.2.1", token }, "context", envelope, controller.signal)).toEqual({ accepted: true });
    expect(receiveContext).toHaveBeenCalledExactlyOnceWith(envelope, expect.any(AbortSignal));
    controller.abort();
    expect(receiveContext.mock.calls[0]![1].aborted).toBe(true);
  });

  it("rejects missing, forged, oversized or conflicting source extensions before context storage", async () => {
    const source = { version: 1 as const, ownerMention: true, textDigest: "c".repeat(64), proof: "e".repeat(64) };
    const envelope = { ownerId, botId: "bot_12345678", chatId: "chat_private", runtimeId: "runtime_preview",
      grantId: "d".repeat(64), event: { eventId: "Ev123", appId: "A123", teamId: "T123", userId: "U456",
        channelId: "C123", ts: "1795000000.000001", threadTs: "1795000000.000001", text: "ordinary source" } };
    const receiveContext = vi.fn().mockResolvedValue(true);
    const bridge = createSlackBridgeRoutes({ ownerId, token, receive: vi.fn(), receiveContext, authority: { authorize: vi.fn() }, now });
    const path = "/api/internal/slack/context";
    const body = JSON.stringify(envelope);
    const base = await signSlackBridgeRequest({ token, path, body, now: now() });
    const extension = await signSlackContextSource({ token, path, body, timestamp: base["x-matrix-slack-timestamp"], source });
    const malformed = JSON.stringify({ ...source, version: 2 });
    const malformedSignature = createHmac("sha256", token)
      .update(`matrix-slack-context-source-v1\nPOST\n${path}\n${base["x-matrix-slack-timestamp"]}\n${body}\n${malformed}`).digest("hex");
    for (const headers of [
      { [SLACK_CONTEXT_SOURCE_HEADER]: extension[SLACK_CONTEXT_SOURCE_HEADER] },
      { [SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER]: extension[SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER] },
      { ...extension, [SLACK_CONTEXT_SOURCE_HEADER]: JSON.stringify({ ...source, ownerMention: false }) },
      { ...extension, [SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER]: "f".repeat(64) },
      { ...extension, [SLACK_CONTEXT_SOURCE_HEADER]: "x".repeat(513) },
      { ...extension, [SLACK_CONTEXT_SOURCE_HEADER]: "{}" },
      { [SLACK_CONTEXT_SOURCE_HEADER]: malformed, [SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER]: malformedSignature },
    ]) {
      expect((await bridge.request(path, { method: "POST", body, headers: { ...base, ...headers } })).status).toBe(401);
    }
    const changedBody = JSON.stringify({ ...envelope, event: { ...envelope.event, text: "substituted source" } });
    const changedBase = await signSlackBridgeRequest({ token, path, body: changedBody, now: now() });
    expect((await bridge.request(path, { method: "POST", body: changedBody, headers: { ...changedBase, ...extension } })).status).toBe(401);
    const changedTimestamp = await signSlackBridgeRequest({ token, path, body, now: new Date(now().getTime() - 1000) });
    expect((await bridge.request(path, { method: "POST", body, headers: { ...changedTimestamp, ...extension } })).status).toBe(401);
    expect((await bridge.request(path, await request(path, { ...envelope, source }))).status).toBe(400);
    expect((await bridge.request(path, { method: "POST", body: JSON.stringify({ ...envelope, source }), headers: { ...base, ...extension } })).status).toBe(401);
    expect(receiveContext).not.toHaveBeenCalled();
  });
  it("accepts bridge signatures through global gateway auth without accepting anonymous events",async()=>{
    const {app:bridge}=setup();const app=new Hono();app.use("*",authMiddleware("owner-session-secret"));app.route("/",bridge);
    const payload={ownerId,organizationId:"org_company",actorId:ownerId,scopeId,action:"manage_members"};
    expect((await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",payload))).status).toBe(200);
    expect((await app.request("/api/internal/slack/authorize",{method:"POST",body:JSON.stringify(payload)})).status).toBe(401);
  });
  it("keeps public readiness and authenticated non-Slack routes outside the bridge signature/body limits", async () => {
    vi.stubEnv("MATRIX_USER_ID", ownerId);
    vi.stubEnv("MATRIX_HANDLE", "pr-2079");
    try {
      const { app: bridge } = setup();
      const app = new Hono();
      app.use("*", authMiddleware("owner-session-secret"));
      app.route("/", bridge); // production registers health and several owner APIs afterward
      app.get("/health", c => c.json({ status: "ok" }));
      app.get("/api/owner/settings", c => c.json({ available: true }));
      app.post("/api/owner/content", async c => c.json({ length: (await c.req.text()).length }));
      expect((await app.request("/health")).status).toBe(200);
      expect((await app.request("/api/owner/settings")).status).toBe(401);
      expect((await app.request("/api/owner/settings", { headers: { authorization: "Bearer owner-session-secret" } })).status).toBe(200);
      expect((await app.request("/api/owner/content", { method: "POST", headers: { authorization: "Bearer owner-session-secret" }, body: "x".repeat(300_000) })).status).toBe(200);
      expect((await app.request("/api/internal/slack/events")).status).toBe(401);
    } finally { vi.unstubAllEnvs(); }
  });
  it("requires a fresh signature over the exact path and body before dispatch", async () => {
    const {app,receive}=setup();
    const envelope={ownerId,organizationId:"org_company",actorId:"user_employee",channelScopeId:scopeId,
      event:{eventId:"Ev123",appId:"A123",teamId:"T123",userId:"U123",channelId:"C123",ts:"1759230000.123",text:"hello",kind:"mention"}};
    const init=await request("/api/internal/slack/events",envelope);
    expect((await app.request("/api/internal/slack/events",init)).status).toBe(202);
    expect(receive).toHaveBeenCalledWith(envelope);
    expect((await app.request("/api/internal/slack/events",{...init,body:JSON.stringify({...envelope,actorId:"user_attacker"})})).status).toBe(401);
    expect((await app.request("/api/internal/slack/events",await request("/api/internal/slack/events",envelope,"b".repeat(64)))).status).toBe(401);
    expect(receive).toHaveBeenCalledTimes(1);
  });
  it("authenticates the private context route separately from dispatching Slack turns", async () => {
    const receive = vi.fn();
    const receiveContext = vi.fn().mockResolvedValue(true);
    const bridge = createSlackBridgeRoutes({ ownerId, token, receive, receiveContext, authority: { authorize: vi.fn() }, now });
    const path = "/api/internal/slack/context";
    const envelope = { ownerId, botId: "bot_12345678", chatId: "chat_private", runtimeId: "preview_runtime",
      grantId: "d".repeat(64), event: { eventId: "Ev123", appId: "A123", teamId: "T123", userId: "U123",
        channelId: "C123", ts: "1759230000.200", threadTs: "1759230000.123", text: "Plain fixture reply" } };
    const signedContext = await request(path, envelope);
    expect((await bridge.request(path, await request("/api/internal/slack/events", envelope))).status).toBe(401);
    expect((await bridge.request(path, { ...signedContext, body: JSON.stringify({ ...envelope, runtimeId: "other_runtime" }) })).status).toBe(401);
    expect((await bridge.request(path, await request(path, { ...envelope, ownerId: "user_other" }))).status).toBe(403);
    expect(receiveContext).not.toHaveBeenCalled();
    expect((await bridge.request(path, signedContext)).status).toBe(202);
    expect(receiveContext).toHaveBeenCalledExactlyOnceWith(envelope, expect.any(AbortSignal));
    expect(receive).not.toHaveBeenCalled();
  });
  it("rejects owner substitution, missing signature, oversized input and expired signatures",async()=>{
    const {app,receive}=setup();
    const body=JSON.stringify({ownerId:"user_other"});
    expect((await app.request("/api/internal/slack/events",await request("/api/internal/slack/events",{ownerId:"user_other"}))).status).toBe(400);
    expect((await app.request("/api/internal/slack/events",{method:"POST",body})).status).toBe(401);
    const old=await signSlackBridgeRequest({token,path:"/api/internal/slack/events",body,now:new Date(now().getTime()-60_000)});
    expect((await app.request("/api/internal/slack/events",{method:"POST",body,headers:old})).status).toBe(401);
    expect((await app.request("/api/internal/slack/events",{method:"POST",body:"x".repeat(300_000)})).status).toBe(413);
    expect(receive).not.toHaveBeenCalled();
  });
  it("requires contributor discussion authority for final Slack publication, refusing a downgraded viewer",async()=>{
    const {app,authorize}=setup();
    const data={ownerId,organizationId:"org_company",actorId:"user_employee",scopeId,action:"discuss"};
    authorize.mockResolvedValue({...data,capability:"discuss",resourceKind:"project",resourceId:"project_company",role:"editor"});
    expect(await (await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:true});
    expect(authorize).toHaveBeenCalledWith({scopeId,actorId:"user_employee",action:"discuss"});
    authorize.mockResolvedValue({...data,capability:"discuss",resourceKind:"project",resourceId:"project_company",role:"viewer"});
    expect(await (await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:false});
  });
  it("validates live project owner authority for channel binding",async()=>{
    const {app,authorize}=setup();
    const data={ownerId,organizationId:"org_company",actorId:ownerId,scopeId,action:"manage_members"};
    expect(await (await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:true});
    authorize.mockResolvedValue({...data,resourceKind:"chat",resourceId:"chat_1",role:"owner"});
    expect(await (await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:false});
  });
  it("requires a receipt-bound publication verifier after fresh contributor discussion authority",async()=>{
    const publication=vi.fn().mockResolvedValue(true);
    const {app,authorize}=setup(publication);
    const data={ownerId,organizationId:"org_company",actorId:"user_employee",scopeId,action:"publish_reply",appId:"A123",teamId:"T123",eventId:"Ev123",textDigest:"d".repeat(64)};
    expect(await(await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:true});
    expect(authorize).toHaveBeenCalledWith({scopeId,actorId:"user_employee",action:"discuss"});
    expect(publication).toHaveBeenCalledWith({organizationId:"org_company",actorId:"user_employee",scopeId,appId:"A123",teamId:"T123",eventId:"Ev123",textDigest:"d".repeat(64)});
    publication.mockResolvedValueOnce(false);
    expect(await(await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:false});
    const {app:missing}=setup();
    expect(await(await missing.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:false});
    authorize.mockResolvedValueOnce({...data,capability:"discuss",resourceKind:"project",resourceId:"project_company",role:"viewer"});
    expect(await(await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).json()).toEqual({allowed:false});
    expect(publication).toHaveBeenCalledTimes(2);
  });
  it.each([{textDigest:"wrong"},{eventId:"not_an_event"},{appId:"B123"},{teamId:"wrong"},{scopeId:"bad"},{actorId:"other"},{eventId:undefined},{sourceProofs:[]}])("rejects malformed or caller-supplied publication proofs %o",async(change)=>{
    const publication=vi.fn().mockResolvedValue(true);const {app}=setup(publication);
    const data={ownerId,organizationId:"org_company",actorId:"user_employee",scopeId,action:"publish_reply",appId:"A123",teamId:"T123",eventId:"Ev123",textDigest:"d".repeat(64),...change};
    expect((await app.request("/api/internal/slack/authorize",await request("/api/internal/slack/authorize",data))).status).toBe(400);
    expect(publication).not.toHaveBeenCalled();
  });

});

it("accepts routed events only with the Dev callback signature on the opted-in machine", async () => {
  const receiveRoutedSlack = vi.fn().mockResolvedValue(false);
  const pilot = { ownerId, machineId: scopeId, handle: "owner-dev", appId: "A123", teamId: "TPILOT", channelId: "COLD",
    botId: "bot_12345678", chatId: "chat_private" };
  const build = (enabled: boolean) => createSlackBridgeRoutes({ ownerId, token, now, receive: vi.fn(), authority: { authorize: vi.fn() },
    devTarget: { ...pilot, ...(enabled ? { agentRoutes: true } : {}) }, receiveRoutedSlack });
  const event = { ownerId, runtimeId: scopeId, appId: pilot.appId, teamId: "T123", channelId: "C001",
    installationGeneration: 2, sourceId: "a".repeat(64), eventId: "Ev001", ts: "123.000001", threadTs: "123.000001", userId: "U123", text: "Natural message" };
  const path = "/api/internal/slack/agent-event";
  const enabled = build(true);
  expect((await build(false).request(path, await request(path,event))).status).toBe(404);
  expect((await enabled.request(path, await request(path,event,"b".repeat(64)))).status).toBe(401);
  expect((await enabled.request(path, await request(path,{...event, channelId:pilot.channelId,teamId:pilot.teamId}))).status).toBe(403);
  expect((await enabled.request(path, await request(path,{...event, ownerId:"user_other"}))).status).toBe(403);
  expect((await enabled.request(path, await request(path,{...event, botId:pilot.botId}))).status).toBe(400);
  expect(receiveRoutedSlack).not.toHaveBeenCalled();
  expect((await enabled.request(path, await request(path,event))).status).toBe(202);
  expect(receiveRoutedSlack).toHaveBeenCalledExactlyOnceWith(event, expect.any(AbortSignal));
});
