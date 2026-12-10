import {Hono} from "hono";
import {describe,it,expect,vi,afterEach} from "vitest";
import {registerOwnerSlack} from "../../packages/gateway/src/startup/slack-owner.js";
import {signSlackBridgeRequest} from "../../packages/contracts/src/slack-bridge.js";
const token="a".repeat(64),ownerId="user_host",now=()=>new Date("2026-09-30T10:00:00Z");
const event={eventId:"Ev123",appId:"A123",teamId:"T123",userId:"U123",channelId:"D123",ts:"1790762400.123",text:"hello",kind:"direct_message"};
async function signed(envelope:unknown){const path="/api/internal/slack/events",body=JSON.stringify(envelope);return {method:"POST",body,headers:{"content-type":"application/json",...await signSlackBridgeRequest({token,path,body,now:now()})}};}
function transport(){return {receive:vi.fn().mockResolvedValue({accepted:true}),drain:vi.fn().mockResolvedValue(undefined),close:vi.fn().mockResolvedValue(undefined)};}
afterEach(()=>vi.useRealTimers());
describe("owner Slack composition",()=>{
 it("admits a scoped event only on the gateway with the matching callback credential",async()=>{
  const app=new Hono(),personal=transport(),scopedToken="b".repeat(64);
  const runtime=registerOwnerSlack({app,ownerId,token,scopedEventToken:scopedToken,authority:{authorize:vi.fn()},personal,now,startDrain:false});
  const dm={ownerId,actorId:ownerId,organizationId:"org_company",event};
  const path="/api/internal/slack/scoped-events",body=JSON.stringify(dm);
  const deliver=async(key:string)=>app.request(path,{method:"POST",body,headers:{"content-type":"application/json",
    ...await signSlackBridgeRequest({token:key,path,body,now:now()})}});
  try{
   expect((await deliver(token)).status).toBe(401);
   expect(personal.receive).not.toHaveBeenCalled();
   expect((await deliver(scopedToken)).status).toBe(202);
   expect(personal.receive).toHaveBeenCalledExactlyOnceWith(dm);
  }finally{await runtime.close();}
 });
 it("routes signed DMs only to personal transport and mentions only to the company transport",async()=>{
  const app=new Hono(),personal=transport(),company=transport(),authority={authorize:vi.fn()};
  const runtime=registerOwnerSlack({app,ownerId,token,authority,personal,company,now,startDrain:false});
  const dm={ownerId,actorId:ownerId,organizationId:"org_company",event};
  expect((await app.request("/api/internal/slack/events",await signed(dm))).status).toBe(202);
  expect(personal.receive).toHaveBeenCalledWith(dm);expect(company.receive).not.toHaveBeenCalled();
  const mention={...dm,actorId:"user_employee",channelScopeId:"b8205675-a985-462c-a1be-5167adb5f6aa",event:{...event,kind:"mention",channelId:"C123"}};
  expect((await app.request("/api/internal/slack/events",await signed(mention))).status).toBe(202);
  expect(company.receive).toHaveBeenCalledWith(mention);expect(personal.receive).toHaveBeenCalledTimes(1);
  await runtime.close();expect(personal.close).toHaveBeenCalledOnce();expect(company.close).toHaveBeenCalledOnce();
 });
 it("fails unavailable services closed and never acknowledges before durable receive",async()=>{
  const app=new Hono(),personal=transport();let release!:()=>void;
  personal.receive.mockImplementation(()=>new Promise<void>(resolve=>{release=resolve;}));
  const runtime=registerOwnerSlack({app,ownerId,token,authority:{authorize:vi.fn()},personal,now,startDrain:false});
  const dm={ownerId,actorId:ownerId,organizationId:"org_company",event};
  const response=Promise.resolve(app.request("/api/internal/slack/events",await signed(dm)));await vi.waitFor(()=>expect(personal.receive).toHaveBeenCalledOnce());
  let settled=false;void response.then(()=>{settled=true;});await Promise.resolve();expect(settled).toBe(false);release();expect((await response).status).toBe(202);
  expect((await app.request("/api/internal/slack/events",await signed({...dm,event:{...event,kind:"mention",channelId:"C123"}}))).status).toBe(503);
  await runtime.close();expect((await app.request("/api/internal/slack/events",await signed(dm))).status).toBe(503);
 });
 it("bounds drain overlap and closes after in-flight work without retaining a timer",async()=>{
  vi.useFakeTimers();const app=new Hono(),personal=transport();let release!:()=>void;
  personal.drain.mockImplementation(()=>new Promise<void>(resolve=>{release=resolve;}));
  const runtime=registerOwnerSlack({app,ownerId,token,authority:{authorize:vi.fn()},personal,now});
  await vi.advanceTimersByTimeAsync(15_000);expect(personal.drain).toHaveBeenCalledTimes(1);
  const closed=runtime.close();expect(personal.close).not.toHaveBeenCalled();release();await closed;
  await vi.advanceTimersByTimeAsync(30_000);expect(personal.drain).toHaveBeenCalledTimes(1);expect(personal.close).toHaveBeenCalledOnce();
 });
 it("registers only unavailable routes when platform bridge authentication is missing",async()=>{
  const app=new Hono();const runtime=registerOwnerSlack({app,ownerId,authority:{authorize:vi.fn()},startDrain:false});
  expect((await app.request("/api/internal/slack/events",{method:"POST"})).status).toBe(503);
  expect((await app.request("/api/company-brain/scopes/anything/search")).status).toBe(503);await runtime.close();
 });
 it("resolves the company publication helper at registration and denies it after shutdown",async()=>{
  const app=new Hono(),publication=vi.fn().mockResolvedValue(true),company={...transport(),authorizePublication:publication};
  const scopeId="b8205675-a985-462c-a1be-5167adb5f6aa";
  const authority={authorize:vi.fn(async({scopeId,actorId,action})=>({scopeId,actorId,ownerId,organizationId:"org_company",resourceKind:"project",resourceId:"project_company",role:"editor",capability:action}))};
  const runtime=registerOwnerSlack({app,ownerId,token,authority:authority as never,company,now,startDrain:false});
  company.authorizePublication=vi.fn().mockResolvedValue(false);
  const path="/api/internal/slack/authorize",data={ownerId,organizationId:"org_company",actorId:"user_employee",scopeId,action:"publish_reply",appId:"A123",teamId:"T123",eventId:"Ev123",textDigest:"d".repeat(64)};
  const call=async()=>{const body=JSON.stringify(data);return app.request(path,{method:"POST",body,headers:{"content-type":"application/json",...await signSlackBridgeRequest({token,path,body,now:now()})}});};
  expect(await(await call()).json()).toEqual({allowed:true});expect(publication).toHaveBeenCalledOnce();
  expect(company.authorizePublication).not.toHaveBeenCalled();
  await runtime.close();expect(await(await call()).json()).toEqual({allowed:false});expect(publication).toHaveBeenCalledOnce();
 });

 it("denies an authorization that finishes after owner transport shutdown",async()=>{
  const app=new Hono();let release!:()=>void;
  const publication=vi.fn(()=>new Promise<boolean>(resolve=>{release=()=>resolve(true);}));
  const scopeId="b8205675-a985-462c-a1be-5167adb5f6aa";
  const authority={authorize:vi.fn(async({scopeId,actorId,action})=>({scopeId,actorId,ownerId,organizationId:"org_company",resourceKind:"project",resourceId:"project_company",role:"editor",capability:action}))};
  const runtime=registerOwnerSlack({app,ownerId,token,authority:authority as never,company:{...transport(),authorizePublication:publication},now,startDrain:false});
  const path="/api/internal/slack/authorize",body=JSON.stringify({ownerId,organizationId:"org_company",actorId:"user_employee",scopeId,action:"publish_reply",appId:"A123",teamId:"T123",eventId:"Ev123",textDigest:"d".repeat(64)});
  const response=app.request(path,{method:"POST",body,headers:{"content-type":"application/json",...await signSlackBridgeRequest({token,path,body,now:now()})}});
  await vi.waitFor(()=>expect(publication).toHaveBeenCalledOnce());await runtime.close();release();
  expect(await(await response).json()).toEqual({allowed:false});
 });

});


describe("Slack owner reply delivery recovery",()=>{
 it.each([["120",120_000],["0",1_000],["999999",3_600_000],["invalid",60_000],[null,60_000]])("retains bounded Retry-After%s only for confirmed429",async(header,expected)=>{
  const {createSlackOwnerClient}=await import("../../packages/gateway/src/startup/slack-owner-client.js");
  const client=createSlackOwnerClient({platformUrl:"https://platform.example.test",handle:"pr-2079",token,scopedRuntime:{token, machineId:"runtime_1",runtimeSlot:"primary"},fetchImpl:async()=>new Response(null,{status:429,headers:header===null?{}:{"retry-after":String(header)}})});
  expect(await client.sendReply({envelope:{ownerId,actorId:ownerId,organizationId:"org_company",event} as never,text:"Reply"})).toEqual({status:"retryable",retryAfterMs:expected});
 });
 it("retains confirmed429 even if rejected-response cleanup fails",async()=>{
  const {createSlackOwnerClient}=await import("../../packages/gateway/src/startup/slack-owner-client.js");
  const client=createSlackOwnerClient({platformUrl:"https://platform.example.test",handle:"pr-2079",token,scopedRuntime:{token, machineId:"runtime_1",runtimeSlot:"primary"},fetchImpl:async()=>new Response(new ReadableStream({cancel(){throw new Error("cancel failed");}}),{status:429,headers:{"retry-after":"120"}})});
  expect(await client.sendReply({envelope:{ownerId,actorId:ownerId,organizationId:"org_company",event} as never,text:"Reply"})).toEqual({status:"retryable",retryAfterMs:120_000});
 });

 it("does not accept successful context or reaction payloads carried by HTTP503",async()=>{
  const {createSlackOwnerClient}=await import("../../packages/gateway/src/startup/slack-owner-client.js");
  const callback=new Hono();callback.post("/internal/slack/context",c=>c.json({available:true,untrusted:true,partial:false,messages:[{text:"should not be accepted"}]},503));
  callback.post("/internal/slack/reactions",c=>c.json({reacted:true},503));
  const client=createSlackOwnerClient({platformUrl:"https://platform.example.test",handle:"pr-2079",token,scopedRuntime:{token, machineId:"runtime_1",runtimeSlot:"primary"},fetchImpl:((url,init)=>callback.request(String(url),init)) as typeof fetch});
  const envelope={ownerId,actorId:ownerId,organizationId:"org_company",event} as never;
  const warning=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try{expect(await client.readThread(envelope)).toBeNull();await client.react(envelope);expect(warning).toHaveBeenCalledWith("[slack-owner] progress reaction unavailable");}finally{warning.mockRestore();}
 });

 it.each([
  [503,{error:"Delivery not ready",code:"receipt_not_ready"},"retryable","receipt_not_ready"],
  [503,{error:"Delivery unavailable"},"uncertain"],
  [503,{sent:true,messageTs:"1790762400.123"},"uncertain"],
  [503,{error:"Delivery not ready",code:"receipt_not_ready",extra:true},"uncertain"],
  [403,{error:"Delivery not ready",code:"receipt_not_ready"},"uncertain"],
  [503,{error:"x".repeat(17*1024),code:"receipt_not_ready"},"uncertain"],
  [503,{error:"Other",code:"receipt_not_ready"},"uncertain"],
  [429,{error:"Rate limited"},"retryable"],
 ])("classifies bounded confirmed no-send reply case%# (HTTP%s)",async(status,body,expected,reason)=>{
  const {createSlackOwnerClient}=await import("../../packages/gateway/src/startup/slack-owner-client.js");
  const callback=new Hono();callback.post("/internal/slack/replies",c=>c.json(body,status as 503));
  const client=createSlackOwnerClient({platformUrl:"https://platform.example.test",handle:"pr-2079",token,scopedRuntime:{token, machineId:"runtime_1",runtimeSlot:"primary"},fetchImpl:((url,init)=>callback.request(String(url),init)) as typeof fetch});
  expect(await client.sendReply({envelope:{ownerId,actorId:ownerId,organizationId:"org_company",event} as never,text:"Reply"})).toEqual(reason?{status:expected,reason}:status===429?{status:expected,retryAfterMs:60_000}:{status:expected});
 });
});
