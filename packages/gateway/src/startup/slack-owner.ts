import {Hono} from "hono";
import type {SlackBridgeEnvelope,SlackPublicationIdentity} from "@matrix-os/contracts/slack-bridge";
import {resolveMessagingPlatformOrigin} from "@matrix-os/contracts";
import type {CollaborationAuthority} from "../collaboration/authority.js";
import {createSlackBridgeRoutes} from "./slack-bridge.js";

interface SlackInboxTransport {
  receive(envelope:SlackBridgeEnvelope):Promise<unknown>;
  drain():Promise<void>;
  close():Promise<void>;
  authorizePublication?(input:SlackPublicationIdentity):Promise<boolean>;
}

/** The ingress acknowledges only durable storage; background passes never overlap. */
export function registerOwnerSlack(options:{
  app:Hono;ownerId:string;token?:string;scopedEventToken?:string;authority:Pick<CollaborationAuthority,"authorize">;
  personal?:SlackInboxTransport;company?:SlackInboxTransport;brainRoutes?:Hono;
  closeCompany?:()=>Promise<void>;
  now?:()=>Date;startDrain?:boolean;
  readApprovalOutcome?:Parameters<typeof createSlackBridgeRoutes>[0]["readApprovalOutcome"];
  decideApproval?:Parameters<typeof createSlackBridgeRoutes>[0]["decideApproval"];
}) {
  let stopping=false;
  let active:Promise<void>|undefined;
  const authorizePublication=options.company?.authorizePublication?.bind(options.company);
  const services=[options.personal,options.company].filter((service):service is SlackInboxTransport=>!!service);
  const unavailable=new Hono();unavailable.all("*",c=>c.json({error:"Slack unavailable"},503));
  if(options.token && /^[a-f0-9]{64}$/.test(options.token)) {
    options.app.route("/",createSlackBridgeRoutes({ownerId:options.ownerId,token:options.token,scopedEventToken:options.scopedEventToken,authority:options.authority,now:options.now,
      ...(options.readApprovalOutcome?{readApprovalOutcome:async input=>{if(stopping)throw new Error("SlackServiceUnavailable");return options.readApprovalOutcome!(input);}}:{}),
      ...(options.decideApproval?{decideApproval:async input=>{if(stopping)throw new Error("SlackServiceUnavailable");return options.decideApproval!(input);}}:{}),
      authorizePublication:async input=>{
        if(stopping || !authorizePublication)return false;
        const allowed=await authorizePublication(input);
        return !stopping && allowed;
      },
      async receive(envelope){
        const service=envelope.event.kind==="direct_message"?options.personal:options.company;
        if(stopping || !service)throw new Error("SlackServiceUnavailable");
        return service.receive(envelope);
      },
    }));
  } else options.app.route("/api/internal/slack",unavailable);
  options.app.route("/api/company-brain",options.brainRoutes??unavailable);
  const drain=()=>{
    if(stopping || active)return;
    active=Promise.allSettled(services.map(service=>service.drain())).then(results=>{
      for(const result of results)if(result.status==="rejected")console.warn("[slack] drain unavailable",result.reason instanceof Error?result.reason.name:"UnknownError");
    }).finally(()=>{active=undefined;});
  };
  const timer=options.startDrain!==false&&services.length?setInterval(drain,5_000):undefined;
  timer?.unref();
  return {async close(){
    stopping=true;if(timer)clearInterval(timer);await active;
    const results=await Promise.allSettled([options.personal?.close(),options.closeCompany?options.closeCompany():options.company?.close()]);
    for(const result of results)if(result.status==="rejected")console.warn("[slack] shutdown unavailable",result.reason instanceof Error?result.reason.name:"UnknownError");
  }};
}

import type { SlackBridgeApprovalRequest } from "@matrix-os/contracts";
import type {Kysely} from "kysely";
import type {ChatRepository} from "../chat/repository.js";
import type {CanonicalChatOrchestrator} from "../chat/orchestrator.js";
import type {ChatExecutionRootResolver} from "../chat/execution-root.js";
import type {GatewayCollaborationRuntime} from "../collaboration/wiring.js";
import {ownerBotExecutor} from "../bots/instantiation.js";
import type {BotServices} from "./bots.js";
import {createSlackOwnerClient} from "./slack-owner-client.js";
import {CanonicalChatOrchestrationError} from "../chat/orchestration-errors.js";
import {startSlackCompany} from "./slack-company.js";
import {bootstrapSlackPersonalDatabase,type SlackPersonalDatabase} from "../slack/personal-database.js";
import {slackPersonalApprovalChoices,SlackPersonalService,createSlackPersonalChatResolver,createSlackPersonalSubmitter,createSlackPersonalResultReader} from "../slack/personal-service.js";

/** Owner-side databases are borrowed from canonical Chat and remain owned by it. */
export async function startOwnerSlack(options:{app:Hono;ownerId?:string;token?:string;platformUrl?:string;handle?:string;
  repository:ChatRepository|null;orchestrator:CanonicalChatOrchestrator|null;executionRoots:ChatExecutionRootResolver|null;
  collaboration:GatewayCollaborationRuntime|null;bots:BotServices|undefined;
}) {
  let personal:SlackPersonalService|undefined;
  let scopedEventToken:string|undefined;
  let company:Awaited<ReturnType<typeof startSlackCompany>>|undefined;
  const ownerId=options.ownerId??"";
  const authority=options.collaboration?.authority??{async authorize(){throw new Error("SlackAuthorityUnavailable");}};
  if(/^user_[A-Za-z0-9_-]+$/.test(ownerId) && options.token && options.platformUrl && options.handle
    && options.repository && options.orchestrator && options.executionRoots && options.bots) {
    try {
      const client=createSlackOwnerClient({platformUrl:options.platformUrl,appOrigin:process.env.MATRIX_APP_ORIGIN,handle:options.handle,token:options.token,
        scopedRuntime:{token:process.env.MATRIX_SYNC_RUNTIME_TOKEN,machineId:process.env.MATRIX_MACHINE_ID,runtimeSlot:process.env.MATRIX_RUNTIME_SLOT}});
      if (client.scopedCallbacksConfigured) scopedEventToken = process.env.MATRIX_SYNC_RUNTIME_TOKEN;
      if(options.collaboration) {
        try {
          company=await startSlackCompany({ownerId,repository:options.repository,
            collaboration:options.collaboration,executionRoots:options.executionRoots,bots:options.bots,client});
        } catch(error:unknown) {
          console.warn("[slack] company composition unavailable",error instanceof Error?error.name:"UnknownError");
        }
      }
      if(options.bots.adapter) {
        const personalDb=options.repository.kysely as unknown as Kysely<SlackPersonalDatabase>;
        await bootstrapSlackPersonalDatabase(personalDb);
        const botDb=ownerBotExecutor(options.repository.kysely);
        const teleportOrigin=resolveMessagingPlatformOrigin(process.env.MATRIX_APP_ORIGIN)??undefined;
        personal=new SlackPersonalService({db:personalDb,ownerId,...(teleportOrigin?{teleportOrigin}:{}),
          ...createSlackPersonalChatResolver({ownerId,instantiation:options.bots.instantiation}),
          submitPersonal:createSlackPersonalSubmitter({db:botDb,orchestrator:options.orchestrator}),
          readResult:createSlackPersonalResultReader(botDb),sendReply:client.sendReply,onAdmitted:client.react,
          // R-S5: Approve/Decline in the DM; the decision goes through decideApproval below (personal principal).
          async prompt(record,input){await client.progress(record.envelope,[{label:"Read your request",done:true},{label:"Waiting for your approval",done:false}],{kind:"approval",...input});}});
      }
    } catch(error:unknown) {
      console.warn("[slack] owner composition unavailable",error instanceof Error?error.name:"UnknownError");
    }
  }
  const { orchestrator, repository } = options;
  const canonicalOutcome = async (input: SlackBridgeApprovalRequest) => {
    if (!repository) throw new Error("SlackApprovalUnavailable");
    const outcome = await repository.getApprovalOutcome({ type: "personal", ownerId: input.ownerId }, input.chatId, input.runId, input.approvalId);
    if (!outcome) return null;
    return outcome.reason !== "expired" && outcome.decision === input.decision ? "applied" as const : "already_decided" as const;
  };
  const readApprovalOutcome = repository ? async (input: SlackBridgeApprovalRequest) => await canonicalOutcome(input) ?? "open_chat" as const : undefined;
  const decideApproval = orchestrator && repository ? async (input: SlackBridgeApprovalRequest): Promise<"applied" | "already_decided" | "open_chat"> => {
    const owner = { type: "personal" as const, ownerId: input.ownerId };
    const { chatId, runId, approvalId, clientRequestId, decision } = input;
    const previous = await canonicalOutcome(input);
    if (previous) return previous;
    const pending = await repository.getPendingApproval(owner, { chatId, runId, approvalId });
    if (!pending || !slackPersonalApprovalChoices(pending).includes(decision)) return "open_chat";
    try {
      await orchestrator.submitApproval(owner, chatId, runId, approvalId, { clientRequestId, decision });
      return "applied";
    } catch (error: unknown) {
      // The writer can commit before the relay receives its response.
      const committed = await canonicalOutcome(input);
      if (committed) return committed;
      if (error instanceof CanonicalChatOrchestrationError && error.status === 409) return "open_chat";
      throw error;
    }
  } : undefined;
  return registerOwnerSlack({app:options.app,ownerId,token:options.token,scopedEventToken,authority,personal,company:company?.service,
    closeCompany:company?.close,brainRoutes:company?.routes,decideApproval,readApprovalOutcome});
}
