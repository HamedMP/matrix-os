import { withAccountDeletionAdmission } from "./account-deletion/admission.js";
import { Hono } from "hono";
import type { Kysely } from "kysely";
import type { Agent } from "undici";
import { z } from "zod/v4";
import type { ClerkAuth } from "./clerk-auth.js";
import { getRunningUserMachineByClerkId, getRunningUserMachineByHandle, getUserMachine, type PlatformDB } from "./db.js";
import { createJourneyUserResolver } from "./journey-routes.js";
import { buildPlatformVerificationToken, timingSafeTokenEquals } from "./platform-token.js";
import type { PlatformCollaborationComposition } from "./collaboration/wiring.js";
import { createSlackApp, loadSlackAppConfig } from "./slack/wiring.js";
import type { SlackDatabase } from "./slack/database.js";
import { loadSlackThreadContextGrant } from "./slack/thread-context.js";
import { loadSlackMentionSummaryRule } from "./slack/mention-summary.js";
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from "./feature-flags/server-flags.js";
import { createSlackHomeTransport, type SlackHome } from "./slack-home-transport.js";
import { createSlackMachineResolver, isSlackMachineAvailable, loadSlackPreviewHandle } from "./slack/home-resolver.js";
import { ActorIdSchema, OrganizationIdSchema, SlackTeamIdSchema } from "./slack/types.js";

const PrivatePreviewSchema = z.strictObject({
  ownerId: ActorIdSchema,
  organizationId: OrganizationIdSchema,
  teamId: SlackTeamIdSchema,
  channelId: z.string().regex(/^C[A-Z0-9]{2,63}$/),
});

function unavailable() {
  const routes=new Hono();
  for(const path of ["/api/slack/*","/webhooks/slack/*","/internal/slack/*","/slack/link"])
    routes.all(path,c=>c.json({error:"Slack unavailable"},503));
  return {routes,async close(){}};
}
export async function bootstrapPlatformSlack(options:{env:NodeJS.ProcessEnv;db:PlatformDB;platformSecret:string;platformJwtSecret:string;
  clerkAuth?:ClerkAuth;collaboration?:PlatformCollaborationComposition;customerVpsProxyDispatcher?:Agent;fetchImpl?:typeof fetch;startCleanup?:boolean;featureFlags?:ServerFeatureFlags}) {
  let config:ReturnType<typeof loadSlackAppConfig>;
  let previewHandle:string|undefined;
  let contextGrant: ReturnType<typeof loadSlackThreadContextGrant>;
  try {config=loadSlackAppConfig(options.env);previewHandle=loadSlackPreviewHandle(options.env);}catch(error:unknown){console.warn("[slack] app configuration unavailable",error instanceof Error?error.name:"UnknownError");return unavailable();}
  try { contextGrant=loadSlackThreadContextGrant(options.env,previewHandle); }
  catch (error) { console.warn("[slack] thread context configuration unavailable",error instanceof Error?error.name:"UnknownError"); }
  const mentionSummaryRule = loadSlackMentionSummaryRule(options.env, contextGrant, previewHandle);
  let privatePreview: z.infer<typeof PrivatePreviewSchema> | undefined;
  if (options.env.SLACK_PREVIEW_PRIVATE_CHANNEL !== undefined) {
    try {
      if (!previewHandle || !config || new URL(config.publicBaseUrl).origin !== `https://${previewHandle}-preview.matrix-os.com`) {
        throw new Error("Slack private Preview origin unavailable");
      }
      privatePreview = PrivatePreviewSchema.parse(JSON.parse(options.env.SLACK_PREVIEW_PRIVATE_CHANNEL));
      if (contextGrant && (contextGrant.scope !== "channel" || contextGrant.appId !== config.appId
        || contextGrant.ownerId !== privatePreview.ownerId || contextGrant.organizationId !== privatePreview.organizationId
        || contextGrant.teamId !== privatePreview.teamId || contextGrant.channelId !== privatePreview.channelId)) {
        throw new Error("Slack private Preview enrollment mismatch");
      }
    } catch (error: unknown) {
      console.warn("[slack] private Preview configuration unavailable", error instanceof Error ? error.name : "UnknownError");
      return unavailable();
    }
  }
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
    fetchImpl:options.fetchImpl,startCleanup:options.startCleanup,
    linkTransaction: (actorId, work) => withAccountDeletionAdmission(options.db, actorId,
      trx => work(trx.executor as unknown as Kysely<SlackDatabase>), options.env),
    contextGrant, mentionSummaryRule, privatePreview,
    isMentionSummaryEnabled: ownerId => resolveRuntimeSwitch(options.featureFlags, {
      flag: PLATFORM_FEATURE_FLAGS.slackMentionSummary, whenUnconfigured: false, whenUnknown: false,
    }, { distinctId: ownerId }),
    workspaceRuntimeCurrent: async ({ ownerId, runtimeId }) => {
      const machine = await getRunningUserMachineByClerkId(options.db, ownerId, previewHandle);
      if (isSlackMachineAvailable(machine, previewHandle)) return machine.clerkUserId === ownerId && machine.machineId === runtimeId;
      const registered = await getUserMachine(options.db, runtimeId);
      if (registered?.clerkUserId === ownerId && !registered.deletedAt && registered.runtimeSlot === (previewHandle ?? "primary")) {
        throw new Error("Slack workspace home unavailable");
      }
      return false;
    },
    dispatchWorkspace: async (event, signal) => {
      const home = await homeFor(event.ownerId);
      if (home.ownerId !== event.ownerId || home.runtimeId !== event.runtimeId) return;
      await rpc(home, "workspace-event", event, signal);
    },
    dispatchContext: async (envelope, signal) => {
      const home = await homeFor(envelope.ownerId);
      if (home.ownerId !== envelope.ownerId || home.runtimeId !== envelope.runtimeId) throw new Error("Slack destination changed");
      await rpc(home, "context", envelope, signal);
    },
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
    dispatch:async({installation,link,binding,event,destination,signal})=>{
      const home=await homeFor(link.actorId,binding?.scopeId,installation.organizationId);
      if(home.ownerId!==destination.ownerId || home.runtimeId!==destination.runtimeId) throw new Error("Slack destination changed");
      await rpc(home,"events",{ownerId:home.ownerId,organizationId:installation.organizationId,actorId:link.actorId,
        ...(binding?.approvedOutput?{channelScopeId:binding.scopeId,companyPublicationApproved:true}:{}),event},signal);
      return {ownerId:home.ownerId};
    },
    authenticateRuntime:async c=>{
      const handle=c.req.header("x-matrix-handle");
      if(!handle || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(handle))return null;
      const machine=await getRunningUserMachineByHandle(options.db,handle);
      const bearer=c.req.header("authorization")?.replace(/^Bearer /,"");
      if (!isSlackMachineAvailable(machine, previewHandle)
        || !timingSafeTokenEquals(bearer, buildPlatformVerificationToken(machine.handle, options.platformSecret))) return null;
      return { ownerId: machine.clerkUserId, runtimeId: machine.machineId };
    },
    authorizeReply:async({destination,ownerId,publication})=>{
      if(destination.ownerId!==ownerId || !await organizations.projection.isCurrentMember({actorId:destination.actorId,organizationId:destination.organizationId}))return false;
      if(!destination.scopeId)return ownerId===destination.actorId && destination.channelId.startsWith("D");
      const home=await homeFor(destination.actorId,destination.scopeId,destination.organizationId);
      if(home.ownerId!==ownerId || home.runtimeId!==destination.runtimeId)return false;
      return (await rpc(home,"authorize",{ownerId,organizationId:destination.organizationId,actorId:destination.actorId,scopeId:destination.scopeId,
        ...(publication?{action:"publish_reply",appId:destination.appId,teamId:destination.teamId,eventId:destination.eventId,textDigest:publication.textDigest}:{action:"discuss"})})).allowed===true;
    },
  });
}
