import { z } from "zod/v4";
import type { SlackBridgeEnvelope } from "@matrix-os/contracts/slack-bridge";
import { matrixChatHandoffUrl, resolveMessagingPlatformOrigin, type SlackProgressRequest, SlackProgressResultSchema, SlackSpendSettleResultSchema, SyncRuntimeSlotSchema } from "@matrix-os/contracts";

const ContextSchema=z.object({available:z.literal(true),untrusted:z.literal(true),partial:z.boolean(),messages:z.array(z.object({
  user:z.string().max(80).optional(),ts:z.string().max(32),thread_ts:z.string().max(32).optional(),text:z.string().max(16_384).optional(),
}).strict()).max(20)}).strict();
const RuntimeCredentialSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  machineId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  runtimeSlot: SyncRuntimeSlotSchema,
});
export function createSlackOwnerClient(options:{platformUrl:string;appOrigin?:string;handle:string;token:string;fetchImpl?:typeof fetch;
  scopedRuntime?: { token?: string; machineId?: string; runtimeSlot?: string };
}) {
  const origin=new URL(options.platformUrl);
  const local=["localhost","127.0.0.1","[::1]"].includes(origin.hostname);
  if((origin.protocol!=="https:" && !(origin.protocol==="http:" && local)) || origin.username || origin.password || origin.search || origin.hash || origin.pathname!=="/"
    || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.handle) || !/^[a-f0-9]{64}$/.test(options.token))throw new Error("Slack transport unavailable");
  const fetchImpl=options.fetchImpl??fetch;
  const scopedRuntime = RuntimeCredentialSchema.safeParse(options.scopedRuntime);
  const scopedHeaders = scopedRuntime.success ? {
    authorization: `Bearer ${scopedRuntime.data.token}`,
    "x-matrix-machine-id": scopedRuntime.data.machineId,
    "x-matrix-runtime-slot": scopedRuntime.data.runtimeSlot,
  } : null;
  async function rpc(path:string,payload:unknown){
    if (!scopedHeaders) throw new Error("Slack runtime credential unavailable");
    const response=await fetchImpl(`${origin.origin}${path}`,{method:"POST",body:JSON.stringify(payload),redirect:"error",signal:AbortSignal.timeout(10_000),
      headers:{"content-type":"application/json","x-matrix-handle":options.handle,...scopedHeaders}});
    if(!response.ok && response.status!==503 && response.status!==401){
      const header=response.headers.get("retry-after");
      const seconds=header!==null && /^\d{1,6}$/.test(header)?Number(header):60;
      const retryAfterMs=response.status===429?Math.min(3600,Math.max(1,seconds))*1000:undefined;
      try{await response.body?.cancel();}catch(error:unknown){console.warn("[slack-owner] rejected response cleanup failed",error instanceof Error?error.name:"UnknownError");}
      return{status:response.status,body:null,retryAfterMs};
    }
    const reader=response.body?.getReader();if(!reader)throw new Error("Slack transport unavailable");
    const chunks:Uint8Array[]=[];let size=0;
    try{while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;
      if(size>16*1024){await reader.cancel();throw new Error("Slack transport unavailable");}chunks.push(next.value);}}
    finally{reader.releaseLock();}
    const body:unknown=JSON.parse(Buffer.concat(chunks,size).toString("utf8"));
    return{status:response.status,body,retryAfterMs:undefined};
  }
  return{
    scopedCallbacksConfigured: scopedRuntime.success,
    async react(envelope:SlackBridgeEnvelope){
      try {
        const result=await rpc("/internal/slack/reactions",{teamId:envelope.event.teamId,eventId:envelope.event.eventId});
        if(result.status<200 || result.status>=300 || !z.object({reacted:z.literal(true)}).strict().safeParse(result.body).success)console.warn("[slack-owner] progress reaction unavailable");
      } catch(error:unknown) {
        console.warn("[slack-owner] progress reaction unavailable",error instanceof Error?error.name:"UnknownError");
      }
    },
    /** Spec 2795 R-S4: post or edit this request's progress checklist. */
    async progress(envelope:SlackBridgeEnvelope,items:Array<{label:string;done:boolean}>,prompt?:SlackProgressRequest["prompt"]){
      if (!scopedHeaders) throw new Error("SlackProgressUnavailable");
      const key = { teamId: envelope.event.teamId, eventId: envelope.event.eventId };
      const personalApproval = envelope.event.kind === "direct_message" && prompt?.kind === "approval";
      let result = await rpc(personalApproval ? "/internal/slack/progress/approval" : "/internal/slack/progress",
        { ...key, items, ...(prompt ? {prompt} : {}) });
      if (personalApproval && result.status === 404) {
        const appOrigin = resolveMessagingPlatformOrigin(options.appOrigin);
        const url = appOrigin && matrixChatHandoffUrl(appOrigin, prompt.chatId);
        const handoff = [{ label: "Open Matrix Chat to review this approval.", done: false }];
        if (url && url.length <= 120) handoff.push({ label: url, done: false });
        result = await rpc("/internal/slack/progress", { ...key, items: [...items.slice(0, 12 - handoff.length), ...handoff] });
      }
      const parsed=SlackProgressResultSchema.safeParse(result.body);
      if(result.status<200 || result.status>=300 || !parsed.success)throw new Error("SlackProgressUnavailable");
      return parsed.data.status;
    },
    /** Spec 2795 R-S11: settle this request's cost against the requester's monthly cap. */
    async settleSpend(envelope:SlackBridgeEnvelope,microusd:number|null){
      if (!scopedHeaders) throw new Error("SlackSpendUnavailable");
      const result=await rpc("/internal/slack/spend",{teamId:envelope.event.teamId,eventId:envelope.event.eventId,microusd});
      const parsed=SlackSpendSettleResultSchema.safeParse(result.body);
      if(result.status<200 || result.status>=300 || !parsed.success)throw new Error("SlackSpendUnavailable");
      return parsed.data;
    },
    async readThread(envelope:SlackBridgeEnvelope){
      try{
        const result=await rpc("/internal/slack/context",{teamId:envelope.event.teamId,eventId:envelope.event.eventId});
        const parsed=ContextSchema.safeParse(result.body);
        return result.status>=200&&result.status<300&&parsed.success?{messages:parsed.data.messages,partial:parsed.data.partial}:null;
      }catch(error:unknown){console.warn("[slack-owner] thread context unavailable",error instanceof Error?error.name:"UnknownError");return null;}
    },
    async sendReply(input:{envelope:SlackBridgeEnvelope;text:string}):Promise<{status:"sent";messageTs:string}|{status:"retryable";reason?:"receipt_not_ready";retryAfterMs?:number}|{status:"uncertain"}>{
      if (!scopedHeaders) return { status: "retryable", reason: "receipt_not_ready" };
      try{
        const result=await rpc("/internal/slack/replies",{teamId:input.envelope.event.teamId,eventId:input.envelope.event.eventId,text:input.text});
        const sent=z.object({sent:z.literal(true),messageTs:z.string().regex(/^\d{1,16}\.\d{1,8}$/)}).strict().safeParse(result.body);
        if(result.status>=200&&result.status<300&&sent.success)return{status:"sent",messageTs:sent.data.messageTs};
        const notReady=result.status===503 && z.object({error:z.literal("Delivery not ready"),code:z.literal("receipt_not_ready")}).strict().safeParse(result.body).success;
        if(notReady)return{status:"retryable",reason:"receipt_not_ready"};
        // The predecessor platform rejects the scoped credential before parsing or posting a reply.
        if(result.status===401 && z.object({error:z.literal("Unauthorized")}).strict().safeParse(result.body).success)
          return {status:"retryable",reason:"receipt_not_ready"};
        const notSent=result.status===503 && z.object({error:z.literal("Try again later"),code:z.literal("reply_not_sent")}).strict().safeParse(result.body).success;
        if(notSent)return{status:"retryable"};
        return result.status===429?{status:"retryable",retryAfterMs:result.retryAfterMs}:{status:"uncertain"};
      }catch(error:unknown){console.warn("[slack-owner] delivery outcome unknown",error instanceof Error?error.name:"UnknownError");return{status:"uncertain"};}
    },
  };
}
