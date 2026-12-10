import {describe,it,expect,vi,beforeEach} from "vitest";
import { Hono } from "hono";
import { Agent } from "undici";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import type {SlackAppRouteOptions} from "../../packages/platform/src/slack/routes.js";
import {makeSlackDevCertificate} from "./slack-dev-certificate-fixture.js";
const {machine,createSlackApp}=vi.hoisted(()=>({machine:vi.fn(),createSlackApp:vi.fn()}));
vi.mock("../../packages/platform/src/db.js",()=>({getRunningUserMachineByClerkId:machine,getRunningUserMachineByHandle:machine,getUserMachine:machine}));
vi.mock("../../packages/platform/src/slack/wiring.js",async(importOriginal)=>({...await importOriginal<object>(),createSlackApp}));
import {bootstrapPlatformSlack} from "../../packages/platform/src/slack-startup.js";
const env={SLACK_APP_ID:"A123",SLACK_CLIENT_ID:"123.456",SLACK_CLIENT_SECRET:"c".repeat(32),SLACK_SIGNING_SECRET:"s".repeat(32),SLACK_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,42).toString("base64"),SLACK_PUBLIC_BASE_URL:"https://app.matrix-os.com"};
const original={machineId:"11111111-1111-4111-8111-111111111111",clerkUserId:"user_original",handle:"original",status:"running",publicIPv4:"192.0.2.1"};
describe("production Slack durable destination routing",()=>{
 beforeEach(()=>{vi.resetAllMocks();machine.mockResolvedValue(original);createSlackApp.mockResolvedValue({});});
 it("keeps the authenticated machine id and refuses a moved Project home for the same owner", async () => {
  const platformSecret = "a".repeat(64);
  const replacement = { ...original, machineId: "22222222-2222-4222-8222-222222222222", handle: "replacement" };
  const fetchImpl = vi.fn(async () => Response.json({ allowed: true }));
  await bootstrapPlatformSlack({
    env, db: { kysely: {} } as never, platformSecret, platformJwtSecret: "j".repeat(64), fetchImpl,
    collaboration: {
      organizations: { projection: { isCurrentMember: async () => true } },
      repository: { getDirectoryRoute: async () => ({ kind: "project", organizationId: "org_company", ownerId: original.clerkUserId, runtimeId: `vps:${replacement.machineId}` }) },
    } as never,
  });
  const options = createSlackApp.mock.calls[0][0] as SlackAppRouteOptions;
  const app = new Hono();
  app.get("/", async c => c.json(await options.authenticateRuntime!(c)));
  const response = await app.request("/", {
    headers: { "x-matrix-handle": original.handle, authorization: `Bearer ${buildPlatformVerificationToken(original.handle, platformSecret)}` },
  });
  expect(await response.json()).toEqual({ ownerId: original.clerkUserId, runtimeId: original.machineId });

  machine.mockResolvedValue(replacement);
  const allowed = await options.authorizeReply!({
    installation: {} as never, ownerId: original.clerkUserId,
    destination: {
      appId: "A123", teamId: "T123", eventId: "Ev123", slackUserId: "U123", actorId: "user_employee",
      ownerId: original.clerkUserId, runtimeId: original.machineId, organizationId: "org_company",
      channelId: "C123", threadTs: "123.456", scopeId: "scope_project", installationGeneration: 1,
    },
  });
  expect(allowed).toBe(false);
  expect(fetchImpl).not.toHaveBeenCalled();
 });
 it.each(["owner","runtime"])("never dispatches after the pinned %s changes between resolution and RPC",async(change)=>{
  const fetchImpl=vi.fn();
  await bootstrapPlatformSlack({env,db:{kysely:{}} as never,platformSecret:"a".repeat(64),platformJwtSecret:"j".repeat(64),collaboration:{organizations:{},repository:{getDirectoryRoute:async()=>({kind:"project",organizationId:"org_company",ownerId:change==="owner"?"user_other":"user_original",runtimeId:"vps:22222222-2222-4222-8222-222222222222"})}} as never,fetchImpl});
  const options=createSlackApp.mock.calls[0][0] as SlackAppRouteOptions;
  const input={installation:{organizationId:"org_company"},link:{actorId:"user_original"},binding:null,event:{kind:"direct_message"}} as never;
  const destination=await options.resolveDestination(input);
  expect(destination).toEqual({ownerId:"user_original",runtimeId:original.machineId});
  machine.mockResolvedValue({...original,...(change==="owner"?{clerkUserId:"user_other"}:{machineId:"22222222-2222-4222-8222-222222222222"})});
  await expect(options.dispatch({...input as object,destination,signal:AbortSignal.timeout(1000)} as never)).rejects.toThrow(/Slack (?:destination changed|home unavailable)/);
  expect(fetchImpl).not.toHaveBeenCalled();
 });
 it("keeps Slack API credentials off the customer VPS connection pool",async()=>{
  const calls:unknown[]=[];
  vi.stubGlobal("fetch",vi.fn(async(_input:unknown,init?:{dispatcher?:unknown})=>{calls.push(init?.dispatcher);return Response.json({allowed:true});}));
  try{
   const vpsPool={} as never;
   await bootstrapPlatformSlack({env,db:{kysely:{}} as never,platformSecret:"a".repeat(64),platformJwtSecret:"j".repeat(64),collaboration:{organizations:{},repository:{}} as never,customerVpsProxyDispatcher:vpsPool});
   const apiFetch=(createSlackApp.mock.calls[0][0] as {fetchImpl?:typeof fetch}).fetchImpl??fetch;
   await apiFetch("https://slack.com/api/oauth.v2.access",{method:"POST",signal:AbortSignal.timeout(1000)});
   expect(calls).toEqual([undefined]);
  }finally{vi.unstubAllGlobals();}
 });
});

it("wires the Dev ingress pool only to the registered private Chat RPC and drains it on close", async () => {
  const ingress = makeSlackDevCertificate();
  const customerVpsProxyDispatcher = new Agent({ connect: { rejectUnauthorized: false } });
  const target = { handle: "owner-dev", machineId: original.machineId, ownerId: original.clerkUserId,
    organizationId: "org_dev", teamId: "T123", channelId: "C123", ownerSlackId: "U123" };
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ accepted: true }));
  let slack: Awaited<ReturnType<typeof bootstrapPlatformSlack>> | undefined;
  let devDispatcher: Agent | undefined;
  try {
    machine.mockResolvedValue({ ...original, handle: target.handle, runtimeSlot: "dev", provisioningClass: "customer" });
    createSlackApp.mockResolvedValue({ routes: new Hono(), close: vi.fn() });
    slack = await bootstrapPlatformSlack({
      env: { ...env, PLATFORM_PREVIEW: "true", SLACK_DEV_ACCEPTANCE: JSON.stringify(target),
        SLACK_DEV_BRIDGE_TOKEN: "d".repeat(64), SLACK_DEV_INGRESS_CA_PEM: ingress.cert,
        SLACK_PUBLIC_BASE_URL: "https://slack-dev-11111111---matrix-platform-preview-fixture-ey.a.run.app" },
      db: { kysely: {} } as never, platformSecret: "a".repeat(64), platformJwtSecret: "j".repeat(64),
      collaboration: { organizations: {}, repository: {} } as never, customerVpsProxyDispatcher, fetchImpl,
    });
    const wiring = createSlackApp.mock.lastCall?.[0] as SlackAppRouteOptions & { fetchImpl: typeof fetch };
    await wiring.fetchImpl("https://slack.com/api/conversations.info", { signal: AbortSignal.timeout(1000) });
    expect(fetchImpl.mock.lastCall?.[1]).not.toHaveProperty("dispatcher");

    await wiring.dispatchContext!({
      runtimeId: target.machineId, ownerId: target.ownerId, botId: "bot_12345678", chatId: "chat_private",
      grantId: "d".repeat(64),
      event: { eventId: "Ev123", appId: "A123", teamId: target.teamId, channelId: target.channelId,
        userId: "U456", ts: "1795000000.000001", threadTs: "1795000000.000001", text: "ordinary source" },
    }, AbortSignal.timeout(1000));
    const [url, init] = fetchImpl.mock.lastCall!;
    devDispatcher = (init as RequestInit & { dispatcher?: Agent }).dispatcher;
    expect(url).toBe("https://192.0.2.1/api/internal/slack/context");
    expect(devDispatcher).toBeInstanceOf(Agent);
    expect(devDispatcher).not.toBe(customerVpsProxyDispatcher);
  } finally {
    await slack?.close();
    ingress.close();
    await customerVpsProxyDispatcher.close();
  }
  expect(devDispatcher?.closed).toBe(true);
});
