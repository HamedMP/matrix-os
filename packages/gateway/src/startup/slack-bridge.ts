import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { RoutedSlackEventSchema, type RoutedSlackEvent, SlackBridgeEnvelopeSchema, SlackBridgeAuthorizationSchema, SlackThreadContextEnvelopeSchema, SlackWorkspaceEventSchema, verifySlackBridgeRequest,
  SLACK_CONTEXT_SOURCE_HEADER, SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER, verifySlackContextSource,
  type SlackBridgeEnvelope, type SlackPublicationIdentity, type SlackThreadContextEnvelope } from "@matrix-os/contracts/slack-bridge";
import type { SlackDevTarget } from "./slack-platform.js";
import { CollaborationAuthorizationError, type CollaborationAuthority } from "../collaboration/authority.js";
import { SlackBridgeApprovalRequestSchema } from "@matrix-os/contracts";

export function createSlackBridgeRoutes(options:{ownerId:string;token:string;authority:Pick<CollaborationAuthority,"authorize">;
  receiveRoutedSlack?(event: RoutedSlackEvent, signal: AbortSignal): Promise<boolean>;
  devTarget?: SlackDevTarget; receive(envelope:SlackBridgeEnvelope):Promise<unknown>; receiveContext?(envelope: SlackThreadContextEnvelope, signal: AbortSignal): Promise<boolean>; authorizePublication?(input:SlackPublicationIdentity):Promise<boolean>;now?:()=>Date;
  /** Spec 2795 R-S5/R-X3: a requester's Slack button decision, applied through the canonical Chat approval writer. */
  decideApproval?(input:z.infer<typeof SlackBridgeApprovalRequestSchema>):Promise<"applied"|"already_decided">}) {
  const app=new Hono();
  app.onError((error,c)=>{
    if(error instanceof z.ZodError || error instanceof SyntaxError) return c.json({error:"Invalid request"},400);
    if(error instanceof CollaborationAuthorizationError) return c.json({error:"Slack unavailable"},403);
    console.warn("[slack-bridge] request failed",error.name);
    return c.json({error:"Slack unavailable"},503);
  });
  app.use("/api/internal/slack/*",bodyLimit({maxSize:256*1024,onError:c=>c.json({error:"Request too large"},413)}));
  app.use("/api/internal/slack/*",async(c,next)=>{
    const body=await c.req.text();
    if(c.req.method!=="POST" || !await verifySlackBridgeRequest({token:options.token,path:c.req.path,body,
      timestamp:c.req.header("x-matrix-slack-timestamp"),signature:c.req.header("x-matrix-slack-signature"),now:options.now?.()})) {
      return c.json({error:"Unauthorized"},401);
    }
    await next();
  });
  const devTarget = options.devTarget;
  app.post("/api/internal/slack/agent-event", async c => {
    if (!devTarget?.agentRoutes) return c.notFound();
    const event = RoutedSlackEventSchema.parse(await c.req.json());
    if (event.workspace || event.ownerId !== options.ownerId || event.ownerId !== devTarget.ownerId || event.runtimeId !== devTarget.machineId
      || event.appId !== devTarget.appId || event.teamId === devTarget.teamId && event.channelId === devTarget.channelId) return c.json({error:"Forbidden"},403);
    if (!options.receiveRoutedSlack) return c.json({error:"Slack unavailable"},503);
    // An authenticated ineligible event is consumed without retries or disclosure of the mapped Agent.
    await options.receiveRoutedSlack(event, c.req.raw.signal);
    return c.json({accepted:true},202);
  });
  app.post("/api/internal/slack/workspace-event", async c => {
    if (devTarget || !options.receiveRoutedSlack) return c.notFound();
    const event = SlackWorkspaceEventSchema.parse(await c.req.json());
    if (event.ownerId !== options.ownerId) return c.json({ error: "Forbidden" }, 403);
    // This signed delivery must reach the saved private scope and provider checks before it can enter the job table.
    await options.receiveRoutedSlack(event, c.req.raw.signal);
    return c.json({ accepted: true }, 202);
  });
  app.post("/api/internal/slack/events",async c=>{
    if (devTarget) return c.json({ error: "Forbidden" }, 403);
    const envelope=SlackBridgeEnvelopeSchema.parse(await c.req.json());
    if(envelope.ownerId!==options.ownerId) return c.json({error:"Forbidden"},403);
    // The service verifies fresh collaboration authority and durably commits before acknowledging.
    await options.receive(envelope);
    return c.json({accepted:true},202);
  });
  app.post("/api/internal/slack/approvals",async c=>{
    const request=SlackBridgeApprovalRequestSchema.parse(await c.req.json());
    if(request.ownerId!==options.ownerId || !options.decideApproval) return c.json({error:"Forbidden"},403);
    return c.json({decided:await options.decideApproval(request)});

  });
  app.post("/api/internal/slack/context", async c => {
    const body = await c.req.text();
    const request = SlackThreadContextEnvelopeSchema.omit({ source: true }).strict().parse(JSON.parse(body));
    const extension = await verifySlackContextSource({
      token: options.token, path: c.req.path, body, timestamp: c.req.header("x-matrix-slack-timestamp"),
      source: c.req.header(SLACK_CONTEXT_SOURCE_HEADER), signature: c.req.header(SLACK_CONTEXT_SOURCE_SIGNATURE_HEADER), now: options.now?.(),
    });
    if (!extension.valid) return c.json({ error: "Unauthorized" }, 401);
    const envelope = extension.source ? { ...request, source: extension.source } : request;
    if (request.ownerId !== options.ownerId) return c.json({ error: "Forbidden" }, 403);
    if (devTarget && (!extension.source || request.summary || request.ownerId !== devTarget.ownerId || request.runtimeId !== devTarget.machineId
      || request.botId !== devTarget.botId || request.chatId !== devTarget.chatId || request.event.teamId !== devTarget.teamId
      || request.event.appId !== devTarget.appId || request.event.channelId !== devTarget.channelId)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!options.receiveContext) return c.json({ error: "Slack unavailable" }, 503);
    if (!await options.receiveContext(envelope, c.req.raw.signal)) return c.json({ error: "Forbidden" }, 403);
    return c.json({ accepted: true }, 202);
  });
  app.post("/api/internal/slack/authorize",async c=>{
    if (devTarget) return c.json({ error: "Forbidden" }, 403);
    const request=SlackBridgeAuthorizationSchema.parse(await c.req.json());
    if(request.ownerId!==options.ownerId) return c.json({allowed:false});
    const action=request.action==="publish_reply"?"discuss":request.action;
    const context=await options.authority.authorize({scopeId:request.scopeId,actorId:request.actorId,action});
    const allowed=context.ownerId===options.ownerId && context.actorId===request.actorId
      && context.organizationId===request.organizationId && context.scopeId===request.scopeId && context.resourceKind==="project"
      && context.capability===action && context.role!=="viewer"
      && (request.action!=="manage_members" || (context.role==="owner" && context.actorId===options.ownerId));
    if(!allowed || request.action!=="publish_reply") return c.json({allowed});
    if(!options.authorizePublication)return c.json({allowed:false});
    try {
      return c.json({allowed:await options.authorizePublication({organizationId:request.organizationId,actorId:request.actorId,
        scopeId:request.scopeId,appId:request.appId,teamId:request.teamId,eventId:request.eventId,textDigest:request.textDigest})===true});
    } catch(error:unknown) {
      if(error instanceof Error && "code" in error && ["forbidden","not_found","conflict"].includes(String(error.code)))return c.json({allowed:false});
      throw error;
    }
  });
  return app;
}
