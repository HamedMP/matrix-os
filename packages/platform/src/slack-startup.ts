import { withAccountDeletionAdmission } from "./account-deletion/admission.js";
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { MatrixComputerHandleSchema, SyncRuntimeSlotSchema } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import type { Agent } from "undici";
import type { ClerkAuth } from "./clerk-auth.js";
import type { ServerFeatureFlags } from "./feature-flags/server-flags.js";
import { getRunningUserMachineByClerkId, getUserMachine, type PlatformDB } from "./db.js";
import { createJourneyUserResolver } from "./journey-routes.js";
import { buildPlatformSyncVerificationToken, buildPlatformVerificationToken, timingSafeTokenEquals } from "./platform-token.js";
import type { PlatformCollaborationComposition } from "./collaboration/wiring.js";
import { createSlackApp, loadSlackAppConfig } from "./slack/wiring.js";
import type { SlackDatabase } from "./slack/database.js";
import { createSlackHomeTransport, type SlackHome } from "./slack-home-transport.js";
import { createSlackMachineResolver, isSlackMachineAvailable, loadSlackPreviewHandle } from "./slack/home-resolver.js";
import { SlackHomeRequestUnsent } from "./slack/types.js";

function unavailable() {
  const routes=new Hono();
  for(const path of ["/api/slack/*","/webhooks/slack/*","/internal/slack/*","/slack/link"])
    routes.all(path,c=>c.json({error:"Slack unavailable"},503));
  return {routes,async close(){}};
}
export async function bootstrapPlatformSlack(options:{env:NodeJS.ProcessEnv;db:PlatformDB;platformSecret:string;platformJwtSecret:string;
  clerkAuth?:ClerkAuth;collaboration?:PlatformCollaborationComposition;customerVpsProxyDispatcher?:Agent;fetchImpl?:typeof fetch;startCleanup?:boolean;
  featureFlags?:ServerFeatureFlags}) {
  let config:ReturnType<typeof loadSlackAppConfig>;
  let previewHandle:string|undefined;
  try {config=loadSlackAppConfig(options.env);previewHandle=loadSlackPreviewHandle(options.env);}catch(error:unknown){console.warn("[slack] app configuration unavailable",error instanceof Error?error.name:"UnknownError");return unavailable();}
  const collaboration=options.collaboration;
  if(!config || !collaboration || !("organizations" in collaboration) || !collaboration.organizations || !options.platformSecret) return unavailable();
  const organizations=collaboration.organizations;
  const directory=collaboration.repository;
  const resolveActor=createJourneyUserResolver({clerkAuth:options.clerkAuth,syncJwtSecret:options.platformJwtSecret});
  const fetchImpl:typeof fetch=options.fetchImpl??((input,init)=>fetch(input,{...init,signal:init?.signal??AbortSignal.timeout(10_000),
    ...(options.customerVpsProxyDispatcher?{dispatcher:options.customerVpsProxyDispatcher}:{})} as RequestInit));
  const rpc=createSlackHomeTransport({fetchImpl});
  const resolveMachine=createSlackMachineResolver({previewHandle,
    findDirectoryRoute:scopeId=>directory.getDirectoryRoute(scopeId),
    findMachineById:id=>getUserMachine(options.db,id),
    findPersonalMachine:(actorId,slot)=>getRunningUserMachineByClerkId(options.db,actorId,slot)});
  async function homeFor(actorId:string,scopeId?:string,organizationId?:string):Promise<SlackHome & {runtimeId:string}> {
    const machine=await resolveMachine(actorId,scopeId,organizationId);
    return {runtimeId:machine.machineId,ownerId:machine.clerkUserId,origin:`https://${machine.publicIPv4}`,token:buildPlatformVerificationToken(machine.handle,options.platformSecret)};
  }
  return createSlackApp({db:options.db.kysely as unknown as Kysely<SlackDatabase>,config,resolveActor,
    // Slack's own API must not use the VPS pool, which does not verify public certificates.
    fetchImpl:options.fetchImpl,startCleanup:options.startCleanup,env:options.env,featureFlags:options.featureFlags,
    linkTransaction: (actorId, work) => withAccountDeletionAdmission(options.db, actorId,
      trx => work(trx.executor as unknown as Kysely<SlackDatabase>), options.env),
    isCurrentMember:input=>organizations.projection.isCurrentMember(input),
    requireOrgAdmin:async input=>{
      const refreshed=await organizations.projection.reconcile(input.organizationId);
      if(!refreshed.verified || !await organizations.projection.isCurrentMember(input))return false;
      const membership=await organizations.repository.getMembership(input);
      return membership?.state==="active" && membership.role==="org:admin";
    },
    authorizeChannelBinding:async input=>{
      const home=await homeFor(input.actorId,input.scopeId,input.organizationId);
      return (await rpc(home,"authorize",{ownerId:home.ownerId,organizationId:input.organizationId,actorId:input.actorId,scopeId:input.scopeId,action:"manage_members"})).allowed===true;
    },
    resolveDestination:async({installation,link,binding})=>{
      const home=await homeFor(link.actorId,binding?.scopeId,installation.organizationId);
      return {ownerId:home.ownerId,runtimeId:home.runtimeId};
    },
    dispatch:async({installation,link,binding,event,destination,signal,verifyAuthority})=>{
      const machine=await resolveMachine(link.actorId,binding?.scopeId,installation.organizationId);
      if(machine.clerkUserId!==destination.ownerId || machine.machineId!==destination.runtimeId) throw new Error("Slack destination changed");
      if(machine.activationState!=="authorized" || machine.runtimeTokenEpoch===undefined) throw new SlackHomeRequestUnsent();
      const home={ownerId:machine.clerkUserId,origin:`https://${machine.publicIPv4}`,token:buildPlatformSyncVerificationToken(machine,options.platformSecret,machine.runtimeTokenEpoch)};
      let ready=false;
      try {ready=(await rpc(home,"scoped-ready",{ownerId:home.ownerId},signal)).allowed===true;}
      catch(error:unknown){console.warn("[slack] scoped callback probe unavailable",error instanceof Error?error.name:"UnknownError");}
      if(!ready) throw new SlackHomeRequestUnsent();
      await rpc(home,"scoped-events",{ownerId:home.ownerId,organizationId:installation.organizationId,actorId:link.actorId,
        ...(binding?.approvedOutput?{channelScopeId:binding.scopeId,companyPublicationApproved:true}:{}),event},signal,verifyAuthority);
      return {ownerId:home.ownerId};
    },
    relayDecision:async({lookupOnly,appId,teamId,eventId,ownerId,chatId,runId,approvalId,decision,destination,signal,verifyAuthority})=>{
      // Opt-in decisions belong to route 3 (B4); only canonical Chat approvals relay today.
      if(decision!=="approve" && decision!=="decline") throw new Error("Slack decision unavailable");
      const home=await homeFor(destination.actorId,destination.scopeId??undefined,destination.organizationId);
      // The decision goes only to the computer the request was pinned to, for the owner the prompt was made for.
      if(destination.ownerId!==ownerId || home.ownerId!==ownerId || home.runtimeId!==destination.runtimeId) throw new Error("Slack destination changed");
      const clientRequestId=`req_slack_${createHash("sha256").update(`${appId}:${teamId}:${eventId}:${approvalId}`).digest("hex").slice(0,48)}`;
      const result=await rpc(home,lookupOnly ? "approval-status" : "approvals",{ownerId,chatId,runId,approvalId,decision,clientRequestId},signal,verifyAuthority);
      if (!result.decided) throw new Error("Slack decision unavailable");
      return result.decided;
    },
    isLegacyReplyWaiter: c => {
      if(c.req.header("x-matrix-machine-id")!==undefined || c.req.header("x-matrix-runtime-slot")!==undefined) return false;
      const handle=MatrixComputerHandleSchema.safeParse(c.req.header("x-matrix-handle"));
      const bearer=/^Bearer ([a-f0-9]{64})$/.exec(c.req.header("authorization")??"")?.[1];
      return handle.success && !!bearer && timingSafeTokenEquals(bearer,buildPlatformVerificationToken(handle.data,options.platformSecret));
    },
    authenticateScopedRuntime: async c => {
      const handle = MatrixComputerHandleSchema.safeParse(c.req.header("x-matrix-handle"));
      const runtimeSlot = SyncRuntimeSlotSchema.safeParse(c.req.header("x-matrix-runtime-slot"));
      const machineId = c.req.header("x-matrix-machine-id");
      const bearer = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header("authorization") ?? "")?.[1];
      if (!handle.success || !runtimeSlot.success || !machineId || !/^[A-Za-z0-9_-]{1,128}$/.test(machineId) || !bearer) return null;
      const machine = await getUserMachine(options.db, machineId);
      if (!isSlackMachineAvailable(machine, previewHandle) || machine.activationState !== "authorized"
        || machine.handle !== handle.data || machine.runtimeSlot !== runtimeSlot.data) return null;
      const token = buildPlatformSyncVerificationToken({ handle: handle.data, machineId, runtimeSlot: runtimeSlot.data }, options.platformSecret, machine.runtimeTokenEpoch);
      return timingSafeTokenEquals(bearer, token) ? { ownerId: machine.clerkUserId, runtimeId: machine.machineId } : null;
    },
    authorizeReply:async({destination,ownerId,runtimeId,publication})=>{
      if(destination.ownerId!==ownerId || !await organizations.projection.isCurrentMember({actorId:destination.actorId,organizationId:destination.organizationId}))return false;
      if(!destination.scopeId)return ownerId===destination.actorId && destination.channelId.startsWith("D");
      const home=await homeFor(destination.actorId,destination.scopeId,destination.organizationId);
      if(home.ownerId!==ownerId || (runtimeId !== undefined && home.runtimeId !== runtimeId))return false;
      return (await rpc(home,"authorize",{ownerId,organizationId:destination.organizationId,actorId:destination.actorId,scopeId:destination.scopeId,
        ...(publication?{action:"publish_reply",appId:destination.appId,teamId:destination.teamId,eventId:destination.eventId,textDigest:publication.textDigest}:{action:"discuss"})})).allowed===true;
    },
  });
}
