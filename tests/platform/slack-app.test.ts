import { createHash, createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapSlackDatabase, type SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SlackRepository, SlackRepositoryError } from "../../packages/platform/src/slack/repository.js";
import { createSlackAppRoutes, type SlackAppRouteOptions } from "../../packages/platform/src/slack/routes.js";
import { createRealCollaborationTestDatabase } from "../gateway/collaboration-test-support.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import { validateSlackInstallUrl } from "../../shell/src/lib/slack-install.js";

const clock = new Date("2026-09-30T10:00:00Z");
const config = { appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32), tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://app.matrix-os.com" };
const org = "org_company";
let db: Kysely<SlackDatabase>;
let destroyFixture: () => Promise<void>;
let repo: SlackRepository;
let app: ReturnType<typeof createSlackAppRoutes>;
let actor: string | null;
let member: boolean;
let admin: boolean;
const dispatch = vi.fn();
const authorizeChannelBinding = vi.fn();
const authorizeReply = vi.fn();
const api = { exchangeCode: vi.fn(), postMessage: vi.fn(), replies: vi.fn(), history: vi.fn(), addReaction: vi.fn(), conversationInfo: vi.fn(), hasChannelMember: vi.fn() };
function signed(payload: unknown) {
  return signedBody(JSON.stringify(payload));
}
function signedBody(body:string,timestamp=String(clock.getTime()/1000)) {
  return { method: "POST", body, headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp,
    "x-slack-signature": `v0=${createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}` } };
}
function envelope(event: object, eventId = "Ev123") { return { type: "event_callback", api_app_id: config.appId, team_id: "T123", event_id: eventId, event }; }
const mention = { type: "app_mention", user: "U123", channel: "C123", text: "<@UBOT> summarize", ts: "123.456" };
function makeApp(overrides:Partial<SlackAppRouteOptions>={}) { return createSlackAppRoutes({ config, repository:repo, api, resolveActor:async()=>actor,
  resolveDestination:async({event})=>({ownerId:event.kind==="direct_message"?"user_employee":"user_admin",runtimeId:"runtime_original"}),
  requireOrgAdmin:async()=>admin,isCurrentMember:async()=>member,authorizeChannelBinding,authenticateRuntime:async()=>({ownerId:actor!,runtimeId:"runtime_original"}),authorizeReply,dispatch,now:()=>clock,...overrides }); }
const mutation=(path:string,method="POST",body:unknown={})=>app.request(path,{method,headers:{"content-type":"application/json",origin:config.publicBaseUrl},body:JSON.stringify(body)});
async function startOAuth(){const response=await mutation("/api/slack/install","POST",{organizationId:org});const url=new URL((await response.json()).url);return `/api/slack/oauth/callback?state=${url.searchParams.get("state")}&code=code`;}
async function linkEmployee(){await repo.createChallenge({hash:"f".repeat(64),appId:"A123",teamId:"T123",slackUserId:"U123"});await repo.completeLink({hash:"f".repeat(64),actorId:"user_employee",organizationId:org});}

beforeEach(async () => {
  if (process.env.MATRIX_TEST_POSTGRES_URL) {
    const fixture = await createRealCollaborationTestDatabase();
    db = fixture.db as unknown as Kysely<SlackDatabase>; destroyFixture = fixture.destroy;
  } else {
    const instance = await KyselyPGlite.create();
    db = new Kysely<SlackDatabase>({ dialect: instance.dialect }); destroyFixture = () => db.destroy();
  }
  await bootstrapSlackDatabase(db);
  repo = new SlackRepository(db, { now: () => clock });
  actor = "user_employee"; member = true; admin = true;
  vi.resetAllMocks();
  authorizeChannelBinding.mockResolvedValue(true);
  authorizeReply.mockImplementation(async ({ installation, destination, ownerId }) => {
    expect(installation).toMatchObject({ appId: "A123", teamId: "T123", state: "active" });
    expect(destination.ownerId).toBe(ownerId);
    return member;
  });
  api.hasChannelMember.mockResolvedValue(true);
  api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: true });
  api.replies.mockResolvedValue({ messages: [{ user: "U123", ts: "123.456", text: "original thread" }], hasMore: false });
  api.postMessage.mockResolvedValue({ ts: "123.999" });
  api.exchangeCode.mockResolvedValue({ appId: "A123", teamId: "T123", botUserId: "UBOT", botToken: "xoxb-secret" });
  dispatch.mockImplementation(async (input) => ({ ownerId: input.event.kind === "direct_message" ? "user_employee" : "user_admin" }));
  await repo.saveInstallation({ appId: "A123", teamId: "T123", organizationId: org, installedBy: "user_admin", botUserId: "UBOT", encryptedBotToken: encryptSlackToken("xoxb-secret", config.tokenEncryptionKey, "A123:T123") });
  app = makeApp();
});
afterEach(async () => { await app.shutdownSlack(); await destroyFixture(); });

describe("Slack app ingress", () => {
  it("pins private Preview OAuth to its owner, organization, and read-only Slack workspace", async () => {
    repo = new SlackRepository(db, {
      now: () => clock,
      linkTransaction: async (_actor, work) => db.transaction().execute(work),
    });
    app = makeApp({ privatePreview: {
      ownerId: "user_admin", organizationId: org, teamId: "T123", channelId: "C123",
    } });
    expect((await mutation("/api/slack/install", "POST", { organizationId: org })).status).toBe(403);
    actor = "user_admin";
    const install = await mutation("/api/slack/install", "POST", { organizationId: org });
    const url = new URL((await install.json()).url);
    expect(url.searchParams.get("scope")).toBe("groups:history,groups:read");
    expect(url.searchParams.get("team")).toBe("T123");
    expect(validateSlackInstallUrl(url.href, config.publicBaseUrl)).toBe(url.href);
    api.exchangeCode.mockResolvedValueOnce({
      appId: "A123", teamId: "T999", botUserId: "UBOT", botToken: "fixture-token", slackUserId: "U123",
    });
    expect((await app.request(`/api/slack/oauth/callback?state=${url.searchParams.get("state")}&code=code`)).status).toBe(403);
    expect(await repo.getInstallation("A123", "T999")).toBeNull();

    api.exchangeCode.mockResolvedValueOnce({
      appId: "A123", teamId: "T123", botUserId: "UBOT", botToken: "fixture-token", slackUserId: "U123",
    });
    expect((await app.request(await startOAuth())).status).toBe(200);
    expect(await repo.getLink("A123", "T123", "U123")).toMatchObject({ actorId: "user_admin", organizationId: org });
    expect((await app.request("/internal/slack/replies", { method: "POST" })).status).toBe(404);
    expect(api.postMessage).not.toHaveBeenCalled();
  });
  it("revokes a private Preview's first pending install before a provider token can commit", async () => {
    repo = new SlackRepository(db, {
      now: () => clock,
      linkTransaction: async (_actor, work) => db.transaction().execute(work),
    });
    actor = "user_admin";
    app = makeApp({ privatePreview: {
      ownerId: actor, organizationId: org, teamId: "T999", channelId: "C123",
    } });
    const callback = await startOAuth();
    let revokeStatus: number | undefined;
    api.exchangeCode.mockImplementationOnce(async () => {
      const request = signed({ ...envelope({ type: "app_uninstalled" }), team_id: "T999" });
      revokeStatus = (await app.request("/webhooks/slack/events", request)).status;
      return { appId: "A123", teamId: "T999", botUserId: "UBOT", botToken: "fixture-token", slackUserId: "U123" };
    });
    expect((await app.request(callback)).status).toBe(409);
    expect(revokeStatus).toBe(200);
    expect(await repo.getInstallation("A123", "T999")).toBeNull();
    expect(await repo.getLink("A123", "T999", "U123")).toBeNull();
  });
  it('limits the mutating OAuth callback before exchanging a code',async()=>{
    const callback=await startOAuth();
    // Browser Request constructors forbid GET bodies; simulate a body-bearing inbound server request.
    const request=new Request(new URL(callback,config.publicBaseUrl),{method:'POST',body:'x'.repeat(256*1024+1),headers:{'content-length':String(256*1024+1)}});
    Object.defineProperty(request,'method',{value:'GET'});
    const response=await app.fetch(request);
    expect(response.status).toBe(413);
    expect(api.exchangeCode).not.toHaveBeenCalled();
  });
  it('hands a browser callback to session refresh without consuming its installation permit', async () => {
    const callback = await startOAuth(); actor = null;
    const response = await app.request(callback, { headers: { accept: 'text/html' } });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/slack/oauth/complete' + new URL(callback, config.publicBaseUrl).search);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(api.exchangeCode).not.toHaveBeenCalled();
    actor = 'user_employee';
    expect((await app.request(callback, { headers: { accept: 'application/json', authorization: 'Bearer refreshed-own-session' } })).status).toBe(200);
  });
  it('keeps invalid and non-browser callbacks unauthorized without forwarding credentials', async () => {
    const callback = await startOAuth(); actor = null;
    expect((await app.request(callback, { headers: { accept: 'application/json' } })).status).toBe(401);
    const invalid = await app.request('/api/slack/oauth/callback?state=&code=private-code', { headers: { accept: 'text/html' } });
    expect(invalid.status).toBe(303);
    expect(invalid.headers.get('location')).toBe('/slack/install?restart=1');
    expect(invalid.headers.get('referrer-policy')).toBe('no-referrer');
    expect((await app.request(callback, { headers: { accept: 'text/html', authorization: 'Bearer invalid' } })).status).toBe(401);
    expect(api.exchangeCode).not.toHaveBeenCalled();
  });
  it.each([null, 'user_admin'])('restarts a stateless browser installation for actor %s without exchanging its code', async (identity) => {
    actor=identity;
    const response=await app.request('/api/slack/oauth/callback?code=opaque-code&state=', {headers:{accept:'text/html'}});
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/slack/install?restart=1');
    expect(api.exchangeCode).not.toHaveBeenCalled();
  });
  it("rejects unsafe callback origins and authenticates events using the live default clock",async()=>{
    for(const publicBaseUrl of ["http://app.matrix-os.com","https://user@app.matrix-os.com","https://app.matrix-os.com/path","https://app.matrix-os.com?bad=1","https://app.matrix-os.com#bad"])
      expect(()=>makeApp({config:{...config,publicBaseUrl}})).toThrow("Slack public origin unavailable");
    app=makeApp({now:undefined});expect((await app.request("/webhooks/slack/events",signedBody(JSON.stringify({type:"url_verification",challenge:"live"}),String(Math.floor(Date.now()/1000))))).status).toBe(200);
  });
  it("requires an account on every public management action and rejects malformed parameters",async()=>{
    const actions=[["/api/slack/install","POST"],["/api/slack/oauth/callback","GET"],["/api/slack/link/complete","POST"],["/api/slack/workspaces/T123/link","DELETE"],["/api/slack/workspaces/T123","DELETE"],["/api/slack/workspaces/T123/channels/C123","PUT"]];
    actor=null;for(const [path,method] of actions) expect((await (method==="GET"?app.request(path):mutation(path,method))).status).toBe(401);
    actor="user_employee";for(const [path,method] of [["/api/slack/install","POST"],["/api/slack/link/complete","POST"],["/api/slack/workspaces/invalid/link","DELETE"],["/api/slack/workspaces/invalid","DELETE"],["/api/slack/workspaces/T123/channels/D123","PUT"]]) expect((await mutation(path,method)).status).toBe(422);
    expect((await app.request("/api/slack/oauth/callback?state=bad&code=bad")).status).toBe(422);
    expect((await app.request("/api/slack/install",{method:"POST",headers:{origin:config.publicBaseUrl},body:"{"})).status).toBe(422);
  });
  it("checks fresh administrator and scope management authority before public mutations",async()=>{
    admin=false;expect((await mutation("/api/slack/install","POST",{organizationId:org})).status).toBe(403);
    expect((await mutation("/api/slack/workspaces/T123","DELETE")).status).toBe(403);
    const configure=()=>mutation("/api/slack/workspaces/T123/channels/C123","PUT",{scopeId:"11111111-1111-4111-8111-111111111111",approvedOutput:true});
    expect((await configure()).status).toBe(403);admin=true;authorizeChannelBinding.mockResolvedValueOnce(false);expect((await configure()).status).toBe(403);
    expect((await mutation("/api/slack/workspaces/T999","DELETE")).status).toBe(403);
    await repo.revokeInstallation("A123","T123");expect((await configure()).status).toBe(403);
  });
  it("lets an administrator cancel a reinstall after webhook revocation, including a callback in flight", async () => {
    await repo.revokeInstallation("A123", "T123");
    const callback = await startOAuth();
    api.exchangeCode.mockImplementationOnce(async () => {
      expect((await mutation("/api/slack/workspaces/T123", "DELETE")).status).toBe(204);
      return { appId: "A123", teamId: "T123", botUserId: "UBOT", botToken: "secret" };
    });
    expect((await app.request(callback)).status).toBe(409);
    expect(await repo.getInstallation("A123", "T123")).toMatchObject({ state: "revoked", generation: 3 });
  });
  it("allows another workspace's callback when an administrator removes a revoked workspace during exchange", async () => {
    await repo.revokeInstallation("A123", "T123");
    const callback = await startOAuth();
    api.exchangeCode.mockImplementationOnce(async () => {
      expect((await mutation("/api/slack/workspaces/T123", "DELETE")).status).toBe(204);
      return { appId: "A123", teamId: "T999", botUserId: "UBOT", botToken: "secret" };
    });
    expect((await app.request(callback)).status).toBe(200);
    expect(await repo.getInstallation("A123", "T999")).toMatchObject({ state: "active" });
  });
  it("retains pending reinstall permits when a nonadministrator requests removal", async () => {
    await repo.revokeInstallation("A123", "T123");
    const callback = await startOAuth();
    admin = false;
    expect((await mutation("/api/slack/workspaces/T123", "DELETE")).status).toBe(403);
    admin = true;
    expect((await app.request(callback)).status).toBe(200);
  });
  it("removes only the authenticated employee link",async()=>{
    await linkEmployee();actor="user_other";expect((await mutation("/api/slack/workspaces/T123/link","DELETE")).status).toBe(204);
    expect(await repo.getLink("A123","T123","U123")).not.toBeNull();actor="user_employee";expect((await mutation("/api/slack/workspaces/T123/link","DELETE")).status).toBe(204);expect(await repo.getLink("A123","T123","U123")).toBeNull();
  });
  it("rejects OAuth app substitution and privilege revocation while the provider responds",async()=>{
    let callback=await startOAuth();api.exchangeCode.mockResolvedValueOnce({appId:"A999",teamId:"T123",botUserId:"UBOT",botToken:"secret"});expect((await app.request(callback)).status).toBe(403);
    callback=await startOAuth();api.exchangeCode.mockImplementationOnce(async()=>{admin=false;return {appId:"A123",teamId:"T123",botUserId:"UBOT",botToken:"secret"};});expect((await app.request(callback)).status).toBe(403);
    expect((await repo.getInstallation("A123","T123"))?.generation).toBe(1);
  });
  it("rejects an older workspace callback after refresh without cancelling another team's consent", async () => {
    const stale = await startOAuth();
    const other = await startOAuth();
    expect((await app.request(await startOAuth())).status).toBe(200);
    const renewed = await repo.getInstallation("A123", "T123");
    expect((await app.request(stale)).status).toBe(409);
    expect(await repo.getInstallation("A123", "T123")).toEqual(renewed);
    api.exchangeCode.mockResolvedValueOnce({ appId: "A123", teamId: "T999", botUserId: "UOTHER", botToken: "other" });
    expect((await app.request(other)).status).toBe(200);
    expect(await repo.getInstallation("A123", "T999")).toMatchObject({ state: "active", generation: 1 });
  });
  it("rejects a delayed exchange after a newer authorization has already committed", async () => {
    const pending = await startOAuth();
    const winner = await startOAuth();
    let committed: Awaited<ReturnType<typeof repo.getInstallation>> = null;
    api.exchangeCode.mockImplementationOnce(async () => {
      expect((await app.request(winner)).status).toBe(200);
      committed = await repo.getInstallation("A123", "T123");
      return { appId: "A123", teamId: "T123", botUserId: "UBOT", botToken: "stale" };
    });
    expect((await app.request(pending)).status).toBe(409);
    expect(committed).toMatchObject({ generation: 1, state: "active" });
    expect(await repo.getInstallation("A123", "T123")).toEqual(committed);
  });
  it("starts a fresh installation after removal without restoring a prior employee link", async () => {
    await linkEmployee();
    expect((await mutation("/api/slack/workspaces/T123", "DELETE")).status).toBe(204);
    expect((await app.request(await startOAuth())).status).toBe(200);
    expect(await repo.getInstallation("A123", "T123")).toMatchObject({ state: "active", generation: 3 });
    expect(await repo.getLink("A123", "T123", "U123")).toBeNull();
  });
  it("does not silently replace a different bot during workspace reauthorization", async () => {
    const original = await repo.getInstallation("A123", "T123");
    api.exchangeCode.mockResolvedValueOnce({ appId: "A123", teamId: "T123", botUserId: "UOTHER", botToken: "other" });
    expect((await app.request(await startOAuth())).status).toBe(409);
    expect(await repo.getInstallation("A123", "T123")).toEqual(original);
  });
  it("returns bounded generic errors for raced OAuth consumption and database failures",async()=>{
    for(const error of [new SlackRepositoryError("capacity"),new SlackRepositoryError("forbidden"),new Error("private-database-path"),"private-database-path"]){
      const callback=await startOAuth();const spy=vi.spyOn(repo,"consumeOAuthState").mockRejectedValueOnce(error);const response=await app.request(callback);spy.mockRestore();
      expect(response.status).toBe(error instanceof SlackRepositoryError?(error.code==="capacity"?429:403):503);expect(await response.text()).not.toContain("private-database-path");
    }
  });
  it("denies expired installation links and handles consumption failures without linking",async()=>{
    const token="a".repeat(43),hash=createHash("sha256").update(token).digest("hex");await repo.createChallenge({hash,appId:"A123",teamId:"T123",slackUserId:"U123"});
    const finish=()=>mutation("/api/slack/link/complete","POST",{token});
    const spy=vi.spyOn(repo,"completeLink").mockRejectedValueOnce(new SlackRepositoryError("conflict"));expect((await finish()).status).toBe(409);spy.mockRestore();
    await repo.revokeInstallation("A123","T123");
    await db.insertInto("slack_link_challenges").values({hash,app_id:"A123",team_id:"T123",slack_user_id:"U123",expires_at:new Date(clock.getTime()+1000),consumed_at:null}).execute();
    expect((await finish()).status).toBe(403);
  });
  it("rejects malformed signed events and ignores external, bot and unsupported messages",async()=>{
    expect((await app.request("/webhooks/slack/events",signedBody("{"))).status).toBe(422);
    expect((await app.request("/webhooks/slack/events",signed({type:"invalid"}))).status).toBe(422);
    expect((await app.request("/webhooks/slack/events",signed({type:"url_verification",challenge:"c",api_app_id:"A999"}))).status).toBe(403);
    for(const event of [{...mention,is_ext_shared:true},{...mention,user_team:"T999"},{...mention,user_team:"T123",subtype:"message_changed"},{...mention,user:"UBOT"},{type:"reaction_added"}]) expect((await app.request("/webhooks/slack/events",signed(envelope(event)))).status).toBe(200);
    expect((await app.request("/webhooks/slack/events",signed({...envelope(mention),is_ext_shared_channel:true}))).status).toBe(200);
    for(const event of [{...mention,user:undefined},{...mention,channel:undefined},{...mention,ts:undefined},{...mention,channel:"D123"},{...mention,type:"message",channel_type:"im"}]) expect((await app.request("/webhooks/slack/events",signed(envelope(event)))).status).toBe(422);
    await repo.revokeInstallation("A123","T123");expect((await app.request("/webhooks/slack/events",signed(envelope(mention)))).status).toBe(403);expect(dispatch).not.toHaveBeenCalled();
  });
  it("normalizes an unexpected parser failure without revealing diagnostics",async()=>{
    for(const route of ["/api/slack/install","/webhooks/slack/events"])for(const error of [new Error("private-parser-path"),"private-parser-path"]){
      const spy=vi.spyOn(JSON,"parse").mockImplementationOnce(()=>{throw error;});
      const response=await app.request(route,route.startsWith("/api")?{method:"POST",headers:{origin:config.publicBaseUrl},body:"{}"}:signed({type:"invalid"}));spy.mockRestore();
      expect(response.status).toBe(422);expect(await response.text()).not.toContain("private-parser-path");
    }
  });
  it("contains body-reader failures at both public ingress boundaries",async()=>{
    for(const route of ["/api/slack/install","/webhooks/slack/events"]){
      const target=makeApp(),wrapper=new Hono();wrapper.use("*",async(c,next)=>{const fail=async()=>{throw Object.assign(new Error("reader unavailable"),{name:"BodyLimitError"});};if(route.startsWith("/api"))c.req.json=fail;else c.req.text=fail;await next();});wrapper.route("/",target);
      expect((await wrapper.request(route,route.startsWith("/api")?{method:"POST",headers:{origin:config.publicBaseUrl},body:"{}"}:signed(mention))).status).toBe(503);await target.shutdownSlack();
    }
    const spy=vi.spyOn(repo,"getInstallation").mockRejectedValueOnce("private-storage-path");const result=await app.request("/webhooks/slack/events",signed(envelope(mention)));spy.mockRestore();expect(result.status).toBe(503);expect(await result.text()).not.toContain("private-storage-path");
  });
  it("bounds simultaneous ingress while draining every retained operation",async()=>{
    let release!:()=>void;const gate=new Promise<null>(resolve=>{release=()=>resolve(null);});const spy=vi.spyOn(repo,"getInstallation").mockImplementation(()=>gate);
    const pending=Array.from({length:256},(_,index)=>app.request("/webhooks/slack/events",signed(envelope(mention,`EvCAP${index}`))));
    try {await vi.waitFor(()=>expect(spy).toHaveBeenCalledTimes(256),{timeout:1000});expect((await app.request("/webhooks/slack/events",signed(envelope(mention,"EvOverflow")))).status).toBe(503);}
    finally{release();await Promise.all(pending);spy.mockRestore();}
  });
  it("returns retryable status on an active receipt, changed personal destination and unknown enqueue failure",async()=>{
    const request=signed(envelope(mention));await repo.claimEvent({appId:"A123",teamId:"T123",eventId:"Ev123"},createHash("sha256").update(request.body).digest("hex"));
    expect((await app.request("/webhooks/slack/events",request)).status).toBe(503);
    await linkEmployee();expect((await app.request("/webhooks/slack/events",signed(envelope(mention,"EvUnbound")))).status).toBe(200);const dm={...mention,type:"message",channel_type:"im",channel:"D123"};
    dispatch.mockResolvedValueOnce({ownerId:"user_other"});expect((await app.request("/webhooks/slack/events",signed(envelope(dm,"EvOther")))).status).toBe(503);
    dispatch.mockRejectedValueOnce("private-home-path");const failed=await app.request("/webhooks/slack/events",signed(envelope(dm,"EvUnknown")));expect(failed.status).toBe(503);expect(await failed.text()).not.toContain("private-home-path");
    await app.shutdownSlack();expect((await app.request("/webhooks/slack/events",request)).status).toBe(503);
  });
  it("requires signature even for url verification and validates app/workspace", async () => {
    const payload = { type: "url_verification", challenge: "challenge", api_app_id: "A123" };
    expect((await app.request("/webhooks/slack/events", { method: "POST", body: JSON.stringify(payload) })).status).toBe(401);
    expect(await (await app.request("/webhooks/slack/events", signed(payload))).json()).toEqual({ challenge: "challenge" });
    expect((await app.request("/webhooks/slack/events", signed(envelope(mention, "EvNo")))).status).toBe(200); // Unmapped channel safely ignored.
    expect(dispatch).not.toHaveBeenCalled();
    expect((await app.request("/webhooks/slack/events", signed({ ...envelope(mention), api_app_id: "A999" }))).status).toBe(403);
  });
  it("queues linked scoped events durably before ack; retries dedup and reject digest changes", async () => {
    await repo.createChallenge({ hash: "a".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "a".repeat(64), actorId: "user_employee", organizationId: org });
    await repo.saveChannelBinding({ appId: "A123", teamId: "T123", organizationId: org, channelId: "C123", scopeId: "11111111-1111-4111-8111-111111111111", approvedOutput: true, configuredBy: "user_admin" });
    const request = signed(envelope(mention));
    expect((await app.request("/webhooks/slack/events", request)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0][0].event.text).toBe(mention.text);
    expect((await app.request("/webhooks/slack/events", request)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledOnce();
    expect((await app.request("/webhooks/slack/events", signed(envelope({ ...mention, text: "changed" })))).status).toBe(409);
    const rows = await db.selectFrom("slack_event_receipts").selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain("summarize");
    expect(rows[0].state).toBe("completed");
  });
  it("pins destination before a lost acknowledgement and never reroutes a retry after channel rebinding", async () => {
    await linkEmployee();
    const binding = { appId:"A123",teamId:"T123",organizationId:org,channelId:"C123",scopeId:"11111111-1111-4111-8111-111111111111",approvedOutput:true,configuredBy:"user_admin" };
    await repo.saveChannelBinding(binding);
    dispatch.mockImplementationOnce(async () => {
      const receipt = await db.selectFrom("slack_event_receipts").selectAll().executeTakeFirstOrThrow();
      expect(receipt.destination_owner_id).toBe("user_admin");
      expect(receipt.destination_runtime_id).toBe("runtime_original");
      expect(receipt.scope_id).toBe(binding.scopeId);
      throw new Error("durable home commit; acknowledgement lost");
    });
    expect((await app.request("/webhooks/slack/events",signed(envelope(mention)))).status).toBe(503);
    await repo.saveChannelBinding({...binding,scopeId:"22222222-2222-4222-8222-222222222222"});
    expect((await app.request("/webhooks/slack/events",signed(envelope(mention)))).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const receipt = await db.selectFrom("slack_event_receipts").selectAll().executeTakeFirstOrThrow();
    expect(receipt.destination_owner_id).toBe("user_admin");
      expect(receipt.destination_runtime_id).toBe("runtime_original");
    expect(receipt.scope_id).toBe(binding.scopeId);
  });
  it("returns retryable failure after a failed home enqueue, and never reacts to bots", async () => {
    await repo.createChallenge({ hash: "b".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "b".repeat(64), actorId: "user_employee", organizationId: org });
    const dm = { type: "message", channel_type: "im", user: "U123", channel: "D123", text: "hello", ts: "123.456" };
    dispatch.mockRejectedValueOnce(new Error("private-path-secret"));
    const failed = await app.request("/webhooks/slack/events", signed(envelope(dm)));
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private-path-secret");
    expect((await app.request("/webhooks/slack/events", signed(envelope(dm)))).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect((await app.request("/webhooks/slack/events", signed(envelope({ ...dm, bot_id: "B123" }, "EvBot")))).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
  it("binds links only to signed private-DM sender and authenticated current member", async () => {
    const dm = { type: "message", channel_type: "im", user: "U123", channel: "D123", text: "connect", ts: "123.456" };
    expect((await app.request("/webhooks/slack/events", signed(envelope(dm)))).status).toBe(200);
    const link = api.postMessage.mock.calls[0][0].text.match(/https:\/\/[^\s]+/)[0];
    const token = new URL(link).searchParams.get("token");
    expect(token).toBeTruthy();
    const complete = () => app.request("/api/slack/link/complete", { method: "POST", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ token }) });
    member = false; expect((await complete()).status).toBe(403);
    member = true; expect((await complete()).status).toBe(200);
    expect((await complete()).status).toBe(409);
    expect((await repo.getLink("A123", "T123", "U123"))?.actorId).toBe(actor);
    expect((await app.request("/api/slack/link/complete", { method: "POST", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ token, slackUserId: "U999" }) })).status).toBe(422);
  });
  it("requires same-session fresh admin for single-use OAuth, pins redirect and encrypts token", async () => {
    const install = await app.request("/api/slack/install", { method: "POST", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ organizationId: org }) });
    const url = new URL((await install.json()).url);
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.matrix-os.com/api/slack/oauth/callback");
    const callback = `/api/slack/oauth/callback?state=${url.searchParams.get("state")}&code=code`;
    actor = "user_other"; expect((await app.request(callback)).status).toBe(403);
    actor = "user_employee"; admin = false; expect((await app.request(callback)).status).toBe(403);
    admin = true; expect((await app.request(callback)).status).toBe(200);
    expect((await app.request(callback)).status).toBe(409);
    expect((await repo.getInstallation("A123", "T123"))?.encryptedBotToken).not.toContain("xoxb-secret");
  });
  it.each([undefined,""," \n\t "])("acknowledges unsupported textless signed messages without home dispatch (%s)",async(text)=>{
    await repo.createChallenge({hash:"e".repeat(64),appId:"A123",teamId:"T123",slackUserId:"U123"});
    await repo.completeLink({hash:"e".repeat(64),actorId:"user_employee",organizationId:org});
    const request=signed(envelope({type:"message",channel_type:"im",user:"U123",channel:"D123",ts:"123.456",...(text===undefined?{}:{text})}));
    expect((await app.request("/webhooks/slack/events",request)).status).toBe(200);
    expect((await app.request("/webhooks/slack/events",request)).status).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();expect(api.postMessage).not.toHaveBeenCalled();
  });
  it.each(["pending","exchanging"])("revokes %s OAuth installation permits and permits a new explicit reinstall",async(phase)=>{
    const begin=async()=>{
      const response=await app.request("/api/slack/install",{method:"POST",headers:{"content-type":"application/json",origin:config.publicBaseUrl},body:JSON.stringify({organizationId:org})});
      const url=new URL((await response.json()).url);return `/api/slack/oauth/callback?state=${url.searchParams.get("state")}&code=code`;
    };
    const callback=await begin();
    if(phase==="pending") expect((await app.request("/api/slack/workspaces/T123",{method:"DELETE",headers:{origin:config.publicBaseUrl}})).status).toBe(204);
    else api.exchangeCode.mockImplementationOnce(async()=>{
      expect((await app.request("/webhooks/slack/events",signed(envelope({type:"app_uninstalled"},"EvUninstall")))).status).toBe(200);
      return {appId:"A123",teamId:"T123",botUserId:"UBOT",botToken:"xoxb-stale"};
    });
    expect((await app.request(callback)).status).toBe(409);
    expect((await repo.getInstallation("A123","T123"))?.state).toBe("revoked");
    expect(api.exchangeCode).toHaveBeenCalledTimes(1); // target workspace is known only after exchange
    expect((await app.request(await begin())).status).toBe(200);
    expect((await repo.getInstallation("A123","T123"))?.state).toBe("active");
    expect((await app.request(callback)).status).toBe(409);
  });
  it("cancels an in-flight first installation on signed uninstall and deduplicates cancellation before a fresh retry",async()=>{
    await db.deleteFrom("slack_installations").execute();
    const begin=async()=>{
      const response=await app.request("/api/slack/install",{method:"POST",headers:{"content-type":"application/json",origin:config.publicBaseUrl},body:JSON.stringify({organizationId:org})});
      const url=new URL((await response.json()).url);return `/api/slack/oauth/callback?state=${url.searchParams.get("state")}&code=code`;
    };
    const uninstall=()=>app.request("/webhooks/slack/events",signed(envelope({type:"app_uninstalled"},"EvFirstUninstall")));
    const callback=await begin();
    api.exchangeCode.mockImplementationOnce(async()=>{
      expect((await uninstall()).status).toBe(200);return {appId:"A123",teamId:"T123",botUserId:"UBOT",botToken:"xoxb-stale"};
    });
    expect((await app.request(callback)).status).toBe(409);expect(await repo.getInstallation("A123","T123")).toBeNull();
    const fresh=await begin();expect((await uninstall()).status).toBe(200);
    expect((await app.request(fresh)).status).toBe(200);expect((await repo.getInstallation("A123","T123"))?.state).toBe("active");
  });
});


describe("Slack reply publication", () => {
  async function admitDm() {
    await repo.createChallenge({ hash: "d".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "d".repeat(64), actorId: "user_employee", organizationId: org });
    await app.request("/webhooks/slack/events", signed(envelope({ type: "message", channel_type: "im", user: "U123", channel: "D123", text: "hello", ts: "123.456" })));
  }
  function reply(text = "response") { return app.request("/internal/slack/replies", { method: "POST", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ teamId: "T123", eventId: "Ev123", text }) }); }
  it.each(["context", "reactions", "replies"])("requires the admitted runtime for Slack %s even when the owner matches", async (route) => {
    await admitDm();
    app = makeApp({ authenticateRuntime: async () => ({ ownerId: "user_employee", runtimeId: "runtime_replacement" }) });
    const request = () => mutation(`/internal/slack/${route}`, "POST", {
      teamId: "T123", eventId: "Ev123", ...(route === "replies" ? { text: "response" } : {}),
    });
    expect((await request()).status).toBe(403);

    await db.updateTable("slack_event_receipts").set({ destination_runtime_id: null }).where("event_id", "=", "Ev123").execute();
    app = makeApp();
    expect((await request()).status).toBe(403);
    expect(authorizeReply).not.toHaveBeenCalled();
    expect(api.conversationInfo).not.toHaveBeenCalled();
    expect(api.replies).not.toHaveBeenCalled();
    expect(api.addReaction).not.toHaveBeenCalled();
    expect(api.postMessage).not.toHaveBeenCalled();
  });
  it("pins replies to admitted home, actor and original channel/thread, and deduplicates successful sends", async () => {
    await admitDm();
    actor = "user_admin"; expect((await reply()).status).toBe(403);
    actor = "user_employee"; expect((await reply()).status).toBe(200);
    expect(api.postMessage.mock.calls[0][0]).toMatchObject({ channelId: "D123", threadTs: "123.456", text: "response" });
    const replay = await reply();
    expect(replay.status).toBe(200); expect(await replay.json()).toEqual({ sent: true, messageTs: "123.999" });
    expect(api.postMessage).toHaveBeenCalledOnce();
    expect((await reply("different")).status).toBe(409);
  });

  it("passes the raw output digest and original receipt into both publication fences",async()=>{
    await admitDm();actor="user_employee";
    const text="Company answer: 語 and <@U123>";
    expect((await reply(text)).status).toBe(200);
    expect(authorizeReply).toHaveBeenCalledTimes(2);
    for(const [input] of authorizeReply.mock.calls) expect(input).toMatchObject({
      publication:{textDigest:createHash("sha256").update(text,"utf8").digest("hex")},
      destination:{appId:"A123",teamId:"T123",eventId:"Ev123",actorId:"user_employee",channelId:"D123",threadTs:"123.456"},
    });
  });
  it("fails closed on revocation and preserves unknown delivery without blindly resending", async () => {
    await admitDm(); actor = "user_employee";
    member = false; expect((await reply()).status).toBe(403); expect(api.postMessage).not.toHaveBeenCalled();
    member = true; api.postMessage.mockRejectedValueOnce(new Error("network lost after write"));
    expect((await reply()).status).toBe(503);
    expect((await reply()).status).toBe(409);
    expect(api.postMessage).toHaveBeenCalledOnce();
    expect((await db.selectFrom("slack_reply_intents").selectAll().executeTakeFirstOrThrow()).state).toBe("unknown");
  });
  it("rechecks current authority after channel metadata latency before publication", async () => {
    await admitDm();
    api.conversationInfo.mockImplementationOnce(async () => { member = false; return { isExternalShared: false, canAccess: true }; });
    expect((await reply()).status).toBe(403);
    expect(api.postMessage).not.toHaveBeenCalled();
  });
});


describe("Slack bounded ingress", () => {
  it("rejects oversized payloads before signature parsing", async () => {
    const response = await app.request("/webhooks/slack/events", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(256 * 1024 + 1) });
    expect(response.status).toBe(413); expect(dispatch).not.toHaveBeenCalled();
  });
  it("returns before Slack's acknowledgement window when destination admission stalls", async () => {
    await repo.createChallenge({ hash: "f".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "f".repeat(64), actorId: "user_employee", organizationId: org });
    dispatch.mockImplementationOnce(async ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
    const started = performance.now();
    const response = await app.request("/webhooks/slack/events", signed(envelope({ type: "message", channel_type: "im", user: "U123", channel: "D123", text: "hello", ts: "123.456" })));
    expect(response.status).toBe(503); expect(performance.now() - started).toBeLessThan(2_200);
    expect(dispatch.mock.calls[0][0].signal.aborted).toBe(true);
  });
});

describe("Slack account-only setup", () => {
  it("rejects cross-origin cookie mutations but permits exact-origin and authenticated bearer clients", async () => {
    const request = (headers: Record<string,string>) => app.request("/api/slack/install", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ organizationId: org }) });
    expect((await request({ origin: "https://attacker.example" })).status).toBe(403);
    expect((await request({})).status).toBe(403);
    expect((await request({ origin: config.publicBaseUrl })).status).toBe(200);
    expect((await request({ authorization: "Bearer authenticated-client-token" })).status).toBe(200);
    actor = null; expect((await request({ authorization: "Bearer unauthenticated" })).status).toBe(401);
  });
  it("offers account-only sign-in and a safe private completion page without querying a runtime", async () => {
    const token = "t".repeat(43);
    actor = null;
    const signedOut = await app.request(`/slack/link?token=${token}`);
    expect(signedOut.status).toBe(200); expect(await signedOut.text()).toContain("/sign-in?");
    expect(signedOut.headers.get("referrer-policy")).toBe("no-referrer");
    actor = "user_employee";
    const signedIn = await app.request(`/slack/link?token=${token}`);
    const page = await signedIn.text();
    expect(page).toContain("Connect your Slack account");
    expect(page).toContain("Your private messages stay between this Slack account and your Matrix account.");
    expect(page).toContain('aria-label="Matrix"');
    expect(page).toContain("@media(max-width:640px)");
    expect(page).toContain("Connect my Matrix");
    expect(signedIn.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect((await app.request("/slack/link?token=%3Cscript%3E")).status).toBe(422);
  });
});


describe("Slack scoped context and publication consent", () => {
  it("requires explicit channel output consent and denies externally shared channels", async () => {
    const request = (body: object) => app.request("/api/slack/workspaces/T123/channels/C123", { method: "PUT", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify(body) });
    const scopeId = "11111111-1111-4111-8111-111111111111";
    expect((await request({ scopeId })).status).toBe(422);
    api.conversationInfo.mockResolvedValueOnce({ isExternalShared: true, canAccess: true });
    expect((await request({ scopeId, approvedOutput: true })).status).toBe(403);
    expect((await request({ scopeId, approvedOutput: true })).status).toBe(200);
    expect((await repo.getChannelBinding("A123", "T123", "C123"))?.approvedOutput).toBe(true);
  });
  it("rechecks org administration after final home management authorization", async () => {
    authorizeChannelBinding.mockResolvedValueOnce(true).mockImplementationOnce(async () => { admin = false; return true; });
    const response = await app.request("/api/slack/workspaces/T123/channels/C123", { method: "PUT", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ scopeId: "11111111-1111-4111-8111-111111111111", approvedOutput: true }) });
    expect(response.status).toBe(403);
    expect(await repo.getChannelBinding("A123", "T123", "C123")).toBeNull();
  });
  it.each(["admin", "scope", "installation"])("denies channel configuration revoked during metadata loading: %s", async (reason) => {
    api.conversationInfo.mockImplementationOnce(async () => {
      if (reason === "admin") admin = false;
      if (reason === "scope") authorizeChannelBinding.mockResolvedValue(false);
      if (reason === "installation") await repo.saveInstallation({ appId: "A123", teamId: "T123", organizationId: org, installedBy: "user_admin", botUserId: "UBOT", encryptedBotToken: "replacement" });
      return { isExternalShared: false, canAccess: true };
    });
    const response = await app.request("/api/slack/workspaces/T123/channels/C123", { method: "PUT", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ scopeId: "11111111-1111-4111-8111-111111111111", approvedOutput: true }) });
    expect(response.status).toBe(403);
    expect(await repo.getChannelBinding("A123", "T123", "C123")).toBeNull();
  });
  it("retrieves only the original thread for its admitted owner and marks content untrusted", async () => {
    await repo.createChallenge({ hash: "0".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "0".repeat(64), actorId: "user_employee", organizationId: org });
    await app.request("/webhooks/slack/events", signed(envelope({ type: "message", channel_type: "im", user: "U123", channel: "D123", text: "hello", ts: "123.456" })));
    const request = () => app.request("/internal/slack/context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ teamId: "T123", eventId: "Ev123" }) });
    actor = "user_admin"; expect((await request()).status).toBe(403);
    actor = "user_employee";
    const result = await request(); expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ available: true, untrusted: true, messages: [{ text: "original thread" }] });
    expect(api.replies.mock.calls[0][0]).toMatchObject({ channelId: "D123", ts: "123.456" });
    api.conversationInfo.mockResolvedValueOnce({ isExternalShared: true, canAccess: true });
    expect(await (await request()).json()).toMatchObject({ available: false, untrusted: true });
    api.replies.mockRejectedValueOnce(new Error("429 private provider detail"));
    const unavailable = await request(); expect(await unavailable.json()).toEqual({ available: false, untrusted: true });
    api.replies.mockImplementationOnce(async () => { member = false; return { messages: [{ ts: "123.456", text: "revoked thread" }], hasMore: false }; });
    const revoked = await request(); expect(revoked.status).toBe(403); expect(await revoked.text()).not.toContain("revoked thread");
  });
});

describe("Slack progress reaction", () => {
  async function admitThread() {
    await repo.createChallenge({ hash: "9".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "9".repeat(64), actorId: "user_employee", organizationId: org });
    await repo.saveChannelBinding({ appId: "A123", teamId: "T123", organizationId: org, channelId: "C123", scopeId: "11111111-1111-4111-8111-111111111111", approvedOutput: true, configuredBy: "user_admin" });
    await app.request("/webhooks/slack/events", signed(envelope({ ...mention, thread_ts: "122.000" })));
    actor = "user_admin";
  }
  const react = (extra: object = {}) => app.request("/internal/slack/reactions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ teamId: "T123", eventId: "Ev123", ...extra }) });
  it("uses only the exact admitted owner's original message and fixed eyes, and deduplicates sent reactions", async () => {
    await admitThread();
    actor = null; expect((await react()).status).toBe(401);
    actor = "user_employee"; expect((await react()).status).toBe(403);
    actor = "user_admin";
    expect((await react({ channelId: "C999" })).status).toBe(422);
    expect((await react({ ts: "999.000" })).status).toBe(422);
    expect((await react({ name: "thumbsup" })).status).toBe(422);
    expect(await (await react()).json()).toEqual({ reacted: true });
    expect(api.addReaction.mock.calls[0][0]).toMatchObject({ channelId: "C123", ts: "123.456", name: "eyes" });
    expect(await (await react()).json()).toEqual({ reacted: true }); expect(api.addReaction).toHaveBeenCalledOnce();
  });
  it("checks revocation and external sharing after provider latency before reacting", async () => {
    await admitThread();
    member = false; expect((await react()).status).toBe(403);
    member = true; api.conversationInfo.mockResolvedValueOnce({ isExternalShared: true, canAccess: true });
    expect((await react()).status).toBe(403);
    api.conversationInfo.mockImplementationOnce(async () => { member = false; return { isExternalShared: false, canAccess: true }; });
    expect((await react()).status).toBe(403); expect(api.addReaction).not.toHaveBeenCalled();
  });
  it("retains uncertain outcome and permits safe retries of only the same exact reaction identity", async () => {
    await admitThread(); api.addReaction.mockRejectedValueOnce(new Error("lost after reaction"));
    expect((await react()).status).toBe(503);
    expect((await db.selectFrom("slack_reaction_intents").selectAll().executeTakeFirstOrThrow()).state).toBe("unknown");
    expect(await (await react()).json()).toEqual({ reacted: true }); expect(api.addReaction).toHaveBeenCalledTimes(2);
    expect((await db.selectFrom("slack_reaction_intents").selectAll().executeTakeFirstOrThrow()).state).toBe("sent");
  });
  it("applies the body bound before accepting a reaction payload", async () => {
    expect((await app.request("/internal/slack/reactions", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(256 * 1024 + 1) })).status).toBe(413);
    expect(api.addReaction).not.toHaveBeenCalled();
  });
});


describe("Slack authority RPC revocation fence", () => {
  it.each(["context", "replies", "reactions"].flatMap((operation) => ["link", "installation", "binding"].map((change) => ({ operation, change }))))("denies $operation when $change changes during final home authorization", async ({ operation, change }) => {
    await repo.createChallenge({ hash: "8".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "8".repeat(64), actorId: "user_employee", organizationId: org });
    const binding = { appId: "A123", teamId: "T123", organizationId: org, channelId: "C123", scopeId: "11111111-1111-4111-8111-111111111111", approvedOutput: true, configuredBy: "user_admin" };
    await repo.saveChannelBinding(binding);
    await app.request("/webhooks/slack/events", signed(envelope(mention)));
    actor = "user_admin";
    authorizeReply.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      if (change === "link") await repo.removeLink("A123", "T123", "user_employee");
      if (change === "installation") await repo.revokeInstallation("A123", "T123");
      if (change === "binding") await repo.saveChannelBinding({ ...binding, scopeId: "22222222-2222-4222-8222-222222222222" });
      return true;
    });
    const response = await app.request(`/internal/slack/${operation}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ teamId: "T123", eventId: "Ev123", ...(operation === "replies" ? { text: "company answer" } : {}) }) });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("original thread");
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(api.addReaction).not.toHaveBeenCalled();
  });
});

it("dispatches a signed ordinary public-channel thread reply through the read-only grant", async () => {
  await linkEmployee();
  const dispatchContext = vi.fn(async () => {});
  app = makeApp({
    contextGrant: {
      appId: config.appId, teamId: "T123", organizationId: org, ownerId: "user_employee", ownerSlackId: "U123",
      runtimeId: "runtime_original", channelId: "C123", threadTs: "123.456", botId: "bot_12345678",
      chatId: "chat_12345678", installationGeneration: 1, linkCreatedAt: clock.toISOString(),
    },
    dispatchContext,
  });
  const recorded = signed(envelope({ type: "message", channel_type: "channel", user: "U456", channel: "C123",
    thread_ts: "123.456", ts: "123.789", text: "Unmentioned reply" }, "EvPlainChannelReply"));
  expect((await app.request("/webhooks/slack/events", recorded)).status).toBe(200);
  expect(dispatchContext).toHaveBeenCalledTimes(1);
  expect(dispatch).not.toHaveBeenCalled();
  expect(api.postMessage).not.toHaveBeenCalled();
});

describe("Slack Dev read-only callbacks", () => {
  beforeEach(() => {
    repo = new SlackRepository(db, { now: () => clock, linkTransaction: (_actor, work) => db.transaction().execute(work) });
  });

  const dev = { handle: "owner-dev", machineId: "a1234567-1234-4123-8123-123456789abc",
    ownerId: "user_employee", organizationId: org, teamId: "T123", channelId: "C123", ownerSlackId: "U123" };
  const installation = { appId: "A123", teamId: "T123", botUserId: "UBOT",
    botToken: "xoxb-slack-fixture", slackUserId: "U123" };

  it("seals the callback for the pinned Dev page and exchanges the code only after authenticated confirmation", async () => {
    const taggedOrigin = 'https://slack-dev-a1234567---matrix-platform-preview-fixture-ey.a.run.app';
    const browser = 'https://app.matrix-os.com';
    app = makeApp({ config: { ...config, publicBaseUrl: taggedOrigin }, readOnlyDev: dev, devBrowserOAuth: true,
      resolveActor: async c => c.req.header('authorization') === 'Bearer clerk-current' ? actor : null });
    const headers = { origin: browser, authorization: 'Bearer clerk-current', 'content-type': 'application/json' };
    const request = (path: string, body: object, overrides: Record<string, string> = {}) =>
      app.request(taggedOrigin + path, { method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify(body) });
    const allowed = await app.request(taggedOrigin + '/api/slack/install', { method: 'OPTIONS', headers: {
      origin: browser, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type',
    } });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(browser);
    expect(allowed.headers.get('access-control-allow-credentials')).toBeNull();
    for (const [path, denied] of [
      ['/api/slack/install', { origin: 'https://other.example' }],
      ['/api/slack/install', { 'access-control-request-headers': 'authorization,x-unknown' }],
      ['/api/slack/oauth/callback', {}],
    ] as const) {
      const response = await app.request(taggedOrigin + path, { method: 'OPTIONS', headers: {
        origin: browser, 'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type', ...denied,
      } });
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect((await request('/api/slack/install', { organizationId: org }, { cookie: '__session=nope' })).status).toBe(403);
    expect((await request('/api/slack/install', { organizationId: org }, { authorization: '' })).status).toBe(403);
    const start = await request('/api/slack/install', { organizationId: org });
    expect(start.status).toBe(200);
    const provider = new URL((await start.json()).url);
    const providerCallback = provider.searchParams.get('redirect_uri');
    expect(providerCallback).toBe(taggedOrigin + '/api/slack/oauth/callback');
    expect(provider.searchParams.get('scope')).toBe('channels:history,channels:read');
    const query = { state: provider.searchParams.get('state')!, code: 'opaque.code' };
    const callback = await app.request(providerCallback + '?' + new URLSearchParams(query), { headers: { accept: 'text/html' } });
    const handoff = new URL(callback.headers.get('location')!);
    expect(callback.status).toBe(303);
    expect(handoff.origin).toBe(browser);
    expect(handoff.pathname).toBe('/vm/owner-dev/slack/oauth/complete');
    expect(handoff.search).toBe('');
    const fragment = new URLSearchParams(handoff.hash.slice(1));
    expect([...fragment.keys()]).toEqual(['ticket']);
    expect(handoff.href).not.toContain(query.state);
    expect(handoff.href).not.toContain(query.code);
    const ticket = fragment.get('ticket')!;
    const browserBody = { ticket };
    expect(callback.headers.get('cache-control')).toBe('no-store');
    expect(callback.headers.get('referrer-policy')).toBe('no-referrer');
    expect(api.exchangeCode).not.toHaveBeenCalled();
    const getOAuthState = vi.spyOn(repo, 'getOAuthState');
    actor = 'user_other';
    expect((await request('/api/slack/oauth/complete', browserBody)).status).toBe(403);
    actor = dev.ownerId;
    expect((await request('/api/slack/oauth/complete', browserBody, { origin: 'https://other.example' })).status).toBe(403);
    expect((await request('/api/slack/oauth/complete', browserBody, { cookie: '__session=nope' })).status).toBe(403);
    expect((await request('/api/slack/oauth/complete', query)).status).toBe(422);
    const [version, iv, tag, ciphertext] = ticket.split('.');
    const tampered = [version, iv, tag, (ciphertext.startsWith('A') ? 'B' : 'A') + ciphertext.slice(1)].join('.');
    expect((await request('/api/slack/oauth/complete', { ticket: tampered })).status).toBe(422);
    for (const override of [
      { config: { ...config, publicBaseUrl: taggedOrigin, appId: 'A456' } },
      { readOnlyDev: { ...dev, machineId: 'b1234567-1234-4123-8123-123456789abc' } },
    ]) {
      const other = makeApp({ config: { ...config, publicBaseUrl: taggedOrigin }, readOnlyDev: dev, devBrowserOAuth: true, ...override });
      const response = await other.request(taggedOrigin + '/api/slack/oauth/complete', {
        method: 'POST', headers, body: JSON.stringify(browserBody),
      });
      expect(response.status).toBe(422);
      await other.shutdownSlack();
    }
    expect(getOAuthState).not.toHaveBeenCalled();
    expect(api.exchangeCode).not.toHaveBeenCalled();
    api.exchangeCode.mockResolvedValueOnce(installation);
    const result = await request('/api/slack/oauth/complete', browserBody);
    expect(result.status).toBe(200);
    expect(result.headers.get('access-control-allow-origin')).toBe(browser);
    expect(result.headers.get('referrer-policy')).toBe('no-referrer');
    expect((await result.json()).connected).toBe(true);
    expect(api.exchangeCode).toHaveBeenCalledExactlyOnceWith({ code: query.code, redirectUri: providerCallback });
    expect((await request('/api/slack/oauth/complete', browserBody)).status).toBe(409);

    const next = await request('/api/slack/install', { organizationId: org });
    const nextState = new URL((await next.json()).url).searchParams.get('state')!;
    const expiredCallback = await app.request(providerCallback + '?' + new URLSearchParams({ ...query, state: nextState }),
      { headers: { accept: 'text/html' } });
    const expiredTicket = new URLSearchParams(new URL(expiredCallback.headers.get('location')!).hash.slice(1)).get('ticket');
    await db.updateTable('slack_oauth_states').set({ expires_at: clock })
      .where('hash', '=', createHash('sha256').update(nextState).digest('hex')).execute();
    expect((await request('/api/slack/oauth/complete', { ticket: expiredTicket })).status).toBe(409);
    expect(api.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it("does not add the browser POST or CORS to an ordinary Slack installation", async () => {
    app = makeApp({ devBrowserOAuth: true });
    const options = await app.request('/api/slack/oauth/complete', { method: 'OPTIONS', headers: {
      origin: config.publicBaseUrl, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type',
    } });
    expect(options.headers.get('access-control-allow-origin')).toBeNull();
    expect((await mutation('/api/slack/oauth/complete')).status).toBe(404);
  });

  it("does not expose workspace scope preview in the isolated Dev Slack app", async () => {
    app = makeApp({ readOnlyDev: dev });
    const response = await app.request("/internal/slack/workspace-source", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamId: dev.teamId, channelNames: ["tech"] }),
    });
    expect(response.status).toBe(404);
  });

  it("binds OAuth to the pinned Matrix owner, team and Slack installer without sending a DM", async () => {
    app = makeApp({ readOnlyDev: dev });
    actor = "user_other";
    expect((await mutation("/api/slack/install", "POST", { organizationId: org })).status).toBe(403);
    actor = dev.ownerId;
    expect((await mutation("/api/slack/install", "POST", { organizationId: "org_other" })).status).toBe(403);
    const authorize = await mutation("/api/slack/install", "POST", { organizationId: org });
    const url = new URL((await authorize.json()).url);
    expect(url.searchParams.get("scope")).toBe("channels:history,channels:read");
    expect(url.searchParams.get("team")).toBe(dev.teamId);
    expect(url.searchParams.get("user_scope")).toBeNull();

    for (const changed of [{ teamId: "T999" }, { slackUserId: "U999" }, { slackUserId: undefined }]) {
      api.exchangeCode.mockResolvedValueOnce({ ...installation, ...changed });
      expect((await app.request(await startOAuth())).status).toBe(403);
    }
    expect(await repo.getLink("A123", "T123", "U123")).toBeNull();
    api.exchangeCode.mockResolvedValueOnce(installation);
    const result = await app.request(await startOAuth());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ connected: true, teamId: "T123",
      ownerBinding: { installationGeneration: 2, linkCreatedAt: clock.toISOString() } });
    expect(await repo.getLink("A123", "T123", "U123")).toMatchObject({ actorId: dev.ownerId, organizationId: org });
    expect(api.postMessage).not.toHaveBeenCalled();
  });

  it("rolls back installation and refuses to replace a conflicting owner link", async () => {
    await repo.createChallenge({ hash: "f".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "f".repeat(64), actorId: "user_other", organizationId: org });
    app = makeApp({ readOnlyDev: dev });
    api.exchangeCode.mockResolvedValueOnce(installation);
    expect((await app.request(await startOAuth())).status).toBe(409);
    expect(await repo.getInstallation("A123", "T123")).toMatchObject({ installedBy: "user_admin", generation: 1 });
    expect(await repo.getLink("A123", "T123", "U123")).toMatchObject({ actorId: "user_other" });
  });

  it("dispatches only signed enrolled channel callbacks without owning Slack write routes", async () => {
    await linkEmployee();
    const dispatchContext = vi.fn();
    api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: true, channelMetadata: { id: "C123", name: "tech" } });
    app = makeApp({ readOnlyDev: dev, dispatchContext, contextGrant: { scope: "channel",
      appId: "A123", ownerId: dev.ownerId, runtimeId: dev.machineId, organizationId: org,
      teamId: dev.teamId, channelId: dev.channelId, ownerSlackId: dev.ownerSlackId, installationGeneration: 1,
      linkCreatedAt: clock.toISOString(), botId: "bot_12345678", chatId: "chat_12345678" } });
    const harmless = { type: "message", user: "U456", channel: "C123", channel_type: "channel",
      text: "Natural conversation", ts: "123.457" };
    const send = (payload: unknown) => app.request("/webhooks/slack/events", signed(payload));
    expect((await send({ ...envelope(harmless), api_app_id: "A999" })).status).toBe(403);
    expect((await send({ ...envelope(harmless), team_id: "T999" })).status).toBe(403);
    for (const ignored of [mention, { ...harmless, channel: "C999" }, { ...harmless, channel: "D123", channel_type: "im" }]) {
      expect((await send(envelope(ignored))).status).toBe(200);
    }
    expect(api.conversationInfo).not.toHaveBeenCalled();
    api.conversationInfo.mockResolvedValueOnce({
      isExternalShared: false, canAccess: true, channelMetadata: { id: "C123", name: "renamed-channel" },
    });
    expect((await send(envelope(harmless, "EvOther"))).status).toBe(200);
    expect(dispatchContext).not.toHaveBeenCalled();
    expect((await send(envelope(harmless))).status).toBe(200);
    expect((await send(envelope(harmless))).status).toBe(200);
    expect(dispatchContext).toHaveBeenCalledOnce();
    expect(dispatchContext).toHaveBeenCalledWith(expect.objectContaining({
      ownerId: dev.ownerId, runtimeId: dev.machineId, source: expect.objectContaining({ ownerMention: false }),
      event: expect.objectContaining({ appId: config.appId, teamId: dev.teamId, channelId: dev.channelId }),
    }), expect.any(AbortSignal));
    expect((await mutation("/api/slack/link/complete")).status).toBe(403);
    expect((await mutation("/api/slack/workspaces/T123/channels/C123", "PUT")).status).toBe(403);
    for (const path of ["/internal/slack/replies", "/internal/slack/reactions"]) {
      expect((await app.request(path, { method: "POST" })).status).toBe(404);
    }
    expect((await app.request("/slack/link")).status).toBe(404);
    expect(dispatch).not.toHaveBeenCalled();
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(api.addReaction).not.toHaveBeenCalled();
  });
});

it("serves two approved channels from one installation without Slack writes or forwarding an event twice", async () => {
  const receive = vi.fn(async () => {});
  const dev = { handle: "owner-dev", machineId: "1ef8382c-18c6-4493-a754-2aac9eb4bd83", ownerId: "user_employee",
    organizationId: org, teamId: "TPILOT", ownerSlackId: "UOLD", channelId: "COLD" };
  await repo.saveInstallation({ appId: "A123", teamId: "T123", organizationId: org, installedBy: dev.ownerId, botUserId: "UBOT",
    encryptedBotToken: encryptSlackToken("xoxb-secret", config.tokenEncryptionKey, "A123:T123") });
  await linkEmployee();
  const channels = [{ channelId: "C001", name: "summary-test", senderId: "U123" }, { channelId: "C002", name: "review-test", senderId: "U234" }];
  api.conversationInfo.mockImplementation(async ({channelId}) => ({ canAccess: true, isExternalShared: false,
    channelMetadata: {id: channelId, name: channels.find(c => c.channelId === channelId)?.name} }));
  app = makeApp({ readOnlyDev: dev, agentChannels: { teamId: "T123", ownerSlackId: "U123", channels },
    dispatchRouted: receive, authenticateRuntime: async () => ({ ownerId: dev.ownerId, runtimeId: dev.machineId }) });
  const candidates = await app.request("/internal/slack/agent-channels", { method: "POST", body: "{}" });
  expect(candidates.status).toBe(200);
  expect((await candidates.json()).channels).toMatchObject(channels);
  const send = (channel: string, user: string, eventId: string) => app.request("/webhooks/slack/events", signed(envelope({
    type: "message", channel_type: "channel", channel, user, ts: "1234.5678", text: "A natural request",
  }, eventId)));
  await send("C001", "U123", "EvOne"); await send("C001", "U123", "EvOne");
  await send("C002", "U234", "EvTwo"); await send("C002", "U123", "EvWrong"); await send("C333", "U123", "EvWrongChannel");
  expect(receive.mock.calls).toMatchObject([[{eventId:"EvOne",channelId:"C001"},expect.anything()],[{eventId:"EvTwo",channelId:"C002"},expect.anything()]]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(api.postMessage).not.toHaveBeenCalled(); expect(api.replies).not.toHaveBeenCalled();
  const claim = repo.claimEvent.bind(repo);
  vi.spyOn(repo, "claimEvent").mockImplementationOnce(async (...input) => {
    const result = await claim(...input);
    await repo.removeLink("A123", "T123", dev.ownerId);
    return result;
  });
  await send("C001", "U123", "EvUnlinkedDuringClaim");
  await send("C001", "U123", "EvUnlinked");
  expect(receive).toHaveBeenCalledTimes(2);
});

it("rejects invalid discovery ceilings without turning them into wildcard channels", async () => {
  const {loadSlackDevAgentChannels} = await import("../../packages/platform/src/slack/agent-channels.js");
  const dev = {handle:"owner-dev",machineId:"1ef8382c-18c6-4493-a754-2aac9eb4bd83",ownerId:"user_employee",organizationId:org,
    ownerSlackId:"U123",teamId:"T123",channelId:"CPILOT"};
  const channel = { channelId:"C001",name:"qa",senderId:"U123" };
  const value = { teamId:dev.teamId, ownerSlackId:dev.ownerSlackId, channels:[channel] };
  expect(loadSlackDevAgentChannels(undefined,dev)).toBeUndefined();
  expect(() => loadSlackDevAgentChannels(JSON.stringify(value))).toThrow();
  for (const channels of [[{...channel,name:"tech"}],[{...channel,channelId:dev.channelId}],[channel,channel]]) {
    expect(() => loadSlackDevAgentChannels(JSON.stringify({...value,channels}),dev)).toThrow();
  }
  expect(loadSlackDevAgentChannels(JSON.stringify(value),dev)).toEqual(value);
});

it("keeps #tech on its original pilot and sends only the Alert channel to route selection on the same installation", async () => {
  const dev = {handle:"owner-dev",machineId:"1ef8382c-18c6-4493-a754-2aac9eb4bd83",ownerId:"user_employee",organizationId:org,
    ownerSlackId:"U123",teamId:"T123",channelId:"C123"};
  await repo.saveInstallation({appId:config.appId,teamId:dev.teamId,organizationId:org,installedBy:dev.ownerId,botUserId:"UBOT",
    encryptedBotToken:encryptSlackToken("xoxb-fixture",config.tokenEncryptionKey,"A123:T123")});
  await linkEmployee();
  const installation = await repo.getInstallation(config.appId,dev.teamId);
  const dispatchContext = vi.fn();
  const dispatchRouted = vi.fn();
  api.conversationInfo.mockImplementation(async ({channelId}) => ({canAccess:true,isExternalShared:false,
    channelMetadata:{id:channelId,name:channelId === "C123" ? "tech" : "app-alerts"}}));
  app = makeApp({readOnlyDev:dev,dispatchContext,dispatchRouted,contextGrant:{scope:"channel",appId:config.appId,ownerId:dev.ownerId,
    runtimeId:dev.machineId,organizationId:org,teamId:dev.teamId,channelId:dev.channelId,ownerSlackId:dev.ownerSlackId,
    installationGeneration:installation!.generation,linkCreatedAt:clock.toISOString(),botId:"bot_12345678",chatId:"chat_12345678"},
    agentChannels:{teamId:dev.teamId,ownerSlackId:dev.ownerSlackId,channels:[{channelId:"CALERT",name:"app-alerts",senderId:"U456"}]}});
  const send = (channel:string,eventId:string) => app.request("/webhooks/slack/events",signed(envelope({
    type:"message",user:"U456",channel,channel_type:"channel",text:"A natural request",ts:"123.456",
  },eventId)));
  await send("C123","EvPilot"); await send("CALERT","EvAlert");
  await send("C123","EvPilot"); await send("CALERT","EvAlert");
  expect(dispatchContext).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({botId:"bot_12345678",chatId:"chat_12345678",
    event:expect.objectContaining({channelId:"C123",eventId:"EvPilot"})}),expect.any(AbortSignal));
  expect(dispatchRouted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({channelId:"CALERT",eventId:"EvAlert"}),expect.any(AbortSignal));
  expect(dispatch).not.toHaveBeenCalled(); expect(api.postMessage).not.toHaveBeenCalled(); expect(api.addReaction).not.toHaveBeenCalled();
});
