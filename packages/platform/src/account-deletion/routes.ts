import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { verifyClerkWebhookSignature } from '../organizations/webhook-signature.js';
import { getAccountDeletionPage } from './page.js';
import { AccountDeletionConflictError } from './repository.js';
import { AccountOwnerIdSchema as Owner } from './owner-id.js';
import { AccountDeletionOwnershipError, type AccountDeletionService } from './types.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import { describeDeletionFailure } from './failure.js';

const Confirm = z.object({ confirm: z.literal(true) }).strict();
const DeletedEvent = z.object({type:z.literal('user.deleted'),data:z.object({id:Owner,deleted:z.literal(true)})});
const UpdatedEvent = z.object({type:z.literal('user.updated'),data:z.object({
  id:Owner,banned:z.boolean().optional(),locked:z.boolean().optional(),deprovisioned:z.boolean().optional(),
  password_last_updated_at:z.number().int().positive().max(8.64e15).nullish().catch(undefined),
})});
const Occurred = z.object({timestamp:z.number().int().positive().max(8.64e15)});
const CreatedEvent = z.object({type:z.literal('user.created'),data:z.object({id:Owner,
  created_at:z.number().int().positive().max(8.64e15).optional().catch(undefined)})});
const SessionEvent = z.object({ type:z.enum(['session.ended','session.revoked']),
  data:z.object({id:z.string().regex(/^sess_[A-Za-z0-9_-]{1,200}$/),user_id:Owner}) });
export interface AccountDeletionExport {
  downloads: Array<{ name: string; url: string }>;
  migrationUrl: string;
  instructions?: string[];
  nextCursor?: string | null;
}
export function createAccountDeletionRoutes(options: {
  service?: AccountDeletionService;
  verify(token: string): Promise<string | null>;
  webhookSecret?: string;
  publishableKey?: string;
  exportData?(owner: string, cursor?: string): Promise<AccountDeletionExport>;
  exportPlatformData?(owner:string): Promise<unknown>;
  registerAppleAuthorization?(owner:string,code:string):Promise<void>;
  recordRecipientLifecycle?(event:{userId:string;state:'active'|'inactive'|'deleted';eventId:string;eventAt:Date}):Promise<void>;
  /** Before recordSessionTermination, which also records the sessions Matrix signs out itself. */
  onSessionRevoked?(event:{userId:string;sessionId:string;at:number}):Promise<void>;
  onPasswordChanged?(userId:string,at:number):Promise<void>;
  recordSessionTermination?(sessionId:string):Promise<void>;
  onUserCreated?(owner:string,now:Date):Promise<void>;
  newRequestsEnabled:boolean;
}): Hono {
  const app = new Hono();
  app.use('*', async(c,next)=> { c.header('Cache-Control','private, no-store'); await next(); });
  const limit = bodyLimit({ maxSize:1024,onError:c=>c.json({error:'Request too large'},413) });
  const hookLimit = bodyLimit({ maxSize:64*1024,onError:c=>c.json({error:'Request too large'},413) });
  const unavailable = () => ({error:'Account deletion is unavailable. Please try again.'});
  async function actor(header: string | undefined): Promise<string | null> {
    if (!header?.startsWith('Bearer ') || header.length>8192) return null;
    try { const owner = await options.verify(header.slice(7)); return Owner.safeParse(owner).success ? owner : null; }
    catch(error:unknown) { console.warn('[account-deletion] authentication failed',error instanceof Error ? error.name : 'UnknownError'); return null; }
  }
  app.get('/account/delete',c=> {
    const nonce=randomBytes(16).toString('base64');
    c.header('X-Frame-Options','DENY');
    c.header('Referrer-Policy','no-referrer');
    c.header('Content-Security-Policy',`default-src 'self'; script-src 'nonce-${nonce}' https://clerk.matrix-os.com; connect-src 'self' https://clerk.matrix-os.com; style-src 'unsafe-inline'; img-src 'self' data: https://img.clerk.com; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'`);
    return c.html(getAccountDeletionPage({nonce,publishableKey:options.publishableKey}));
  });
  for (const path of ['/api/account/delete','/api/account/delete/export','/api/account/delete/export/platform'] as const) {
    app.get(path,async c=> {
      const owner=await actor(c.req.header('authorization'));
      if (!owner) return c.json({error:'Unauthorized'},401);
      if (!options.service) return c.json(unavailable(),503);
      try {
        if (path.includes('/export')) {
          const query=z.object({cursor:z.string().max(4096).optional()}).strict().safeParse(c.req.query());
          if(!query.success)return c.json({error:'Invalid request'},422);
          const status=await options.service.get(owner);
          if (status.status==='processing'||status.status==='completed'||(status.status==='scheduled'&&status.erasesAfter&&Date.parse(status.erasesAfter)<=Date.now())) return c.json({error:'Data is no longer available for download.'},409);
          if(path.endsWith('/platform')){if(!options.exportPlatformData)return c.json(unavailable(),503);c.header('Content-Disposition','attachment; filename="matrix-account.json"');return c.json(await options.exportPlatformData(owner));}
          if (!options.exportData) return c.json(unavailable(),503);
          return c.json(await options.exportData(owner,query.data.cursor));
        }
        return c.json(await options.service.get(owner));
      } catch(error:unknown) { console.error('[account-deletion] read failed',error instanceof Error ? error.name:'UnknownError'); return c.json(unavailable(),503); }
    });
  }
  for (const path of ['/api/account/delete','/api/account/delete/cancel'] as const) {
    app.post(path,limit,async c=> {
      const owner=await actor(c.req.header('authorization'));
      if (!owner) return c.json({error:'Unauthorized'},401);
      let payload:unknown;
      try { payload=await c.req.json(); }
      catch(error:unknown) { if (!(error instanceof SyntaxError)) throw error; return c.json({error:'Invalid request'},400); }
      if (!Confirm.safeParse(payload).success) return c.json({error:'Confirm the account deletion request.'},422);
      if (!options.service) return c.json(unavailable(),503);
      if (!path.endsWith('/cancel') && options.newRequestsEnabled === false) return c.json(unavailable(),503);
      try {
        const status=path.endsWith('/cancel') ? await options.service.cancel(owner) : await options.service.schedule(owner);
        return c.json(status,path.endsWith('/cancel')||status.status==='completed'?200:202);
      } catch(error:unknown) {
        if (error instanceof AccountDeletionOwnershipError) return c.json({error:'Transfer organization and shared project ownership before deleting your account.',code:'ownership_transfer_required'},409);
        if (error instanceof AccountDeletionConflictError) return c.json({error:'Cancellation is not available at this stage.'},409);
        const failure=describeDeletionFailure(error);
        console.error('[account-deletion] request failed',`stage=${failure.stage}`,`error=${failure.errorName}`,
          ...(failure.upstreamStatus===undefined ? [] : [`upstream=${failure.upstreamStatus}`]));
        return c.json(unavailable(),503);
      }
    });
  }
  app.post('/api/account/apple-token',bodyLimit({maxSize:8192,onError:c=>c.json({error:'Request too large'},413)}),async c=> {
    const owner=await actor(c.req.header('authorization'));
    if(!owner)return c.json({error:'Unauthorized'},401);
    let payload:unknown;
    try{payload=await c.req.json();}catch(error:unknown){if(!(error instanceof SyntaxError))throw error;return c.json({error:'Invalid request'},400);}
    const parsed=z.object({code:z.string().min(1).max(4096)}).strict().safeParse(payload);
    if(!parsed.success)return c.json({error:'Invalid request'},422);
    if(!options.registerAppleAuthorization)return c.json(unavailable(),503);
    try{await options.registerAppleAuthorization(owner,parsed.data.code);return c.json({stored:true});}
    catch(error:unknown){console.error('[account-deletion] Apple authorization capture failed',error instanceof Error?error.name:'UnknownError');return c.json(unavailable(),503);}
  });
  app.post('/webhooks/clerk/users',hookLimit,async c=> {
    // Signup events only need the signing secret; deletion and session events also need the deletion service.
    if (!options.webhookSecret) return c.json(unavailable(),503);
    const body=await c.req.text();
    const verified=verifyClerkWebhookSignature({signingSecret:options.webhookSecret,body,headers:c.req.header()});
    if (!verified.ok) return c.json({error:'Invalid webhook'},401);
    let payload:unknown;
    try { payload=JSON.parse(body); }
    catch(error:unknown) { if (!(error instanceof SyntaxError)) throw error; return c.json({error:'Invalid webhook'},400); }
    const kind=z.object({type:z.string().max(128)}).safeParse(payload);
    if (!kind.success) return c.json({error:'Invalid webhook'},422);
    const service=options.service;
    if (!service && kind.data.type!=='user.created') return c.json(unavailable(),503);
    if (kind.data.type==='session.ended' || kind.data.type==='session.revoked') {
      const session=SessionEvent.safeParse(payload);
      if (!session.success) return c.json({error:'Invalid webhook'},422);
      const occurred=Occurred.safeParse(payload);
      try {
        if (session.data.type==='session.revoked') await options.onSessionRevoked?.({userId:session.data.data.user_id,
          sessionId:session.data.data.id,at:occurred.success?occurred.data.timestamp:Date.now()});
        await options.recordSessionTermination?.(session.data.data.id); return c.json({received:true});
      }
      catch(error:unknown) { logEvent('ERROR','clerk.session_webhook_failed',{clerkUserId:session.data.data.user_id,
        errorName:errorNameOf(error)}); return c.json(unavailable(),503); }
    }
    if (kind.data.type==='user.created') {
      const created=CreatedEvent.safeParse(payload);
      if (!created.success) return c.json({error:'Invalid webhook'},422);
      // Svix retries can arrive days late; the window starts at Clerk's signup time when it is earlier.
      const now=Date.now(),signedUpAt=Math.min(now,created.data.data.created_at??now);
      try { await options.onUserCreated?.(created.data.data.id,new Date(signedUpAt)); return c.json({received:true}); }
      catch(error:unknown) { logEvent('ERROR','clerk.user_created_webhook_failed',{clerkUserId:created.data.data.id,
        errorName:errorNameOf(error)}); return c.json(unavailable(),503); }
    }
    if (kind.data.type!=='user.deleted' && kind.data.type!=='user.updated') return c.json({received:true});
    if (!service) return c.json(unavailable(),503);
    const event=kind.data.type==='user.deleted' ? DeletedEvent.safeParse(payload) : UpdatedEvent.safeParse(payload);
    if (!event.success) return c.json({error:'Invalid webhook'},422);
    const eventId=z.string().min(1).max(255).safeParse(c.req.header('svix-id'));
    const timestamp=z.coerce.number().int().positive().safeParse(c.req.header('svix-timestamp'));
    if (!eventId.success || !timestamp.success) return c.json({error:'Invalid webhook'},422);
    const occurred=Occurred.safeParse(payload);
    const inactive=kind.data.type==='user.updated'
      && (('banned' in event.data.data && event.data.data.banned === true)
        || ('locked' in event.data.data && event.data.data.locked === true)
        || ('deprovisioned' in event.data.data && event.data.data.deprovisioned === true));
    const state=kind.data.type==='user.deleted' ? 'deleted' : inactive ? 'inactive' : 'active';
    try {
      if (options.recordRecipientLifecycle) await options.recordRecipientLifecycle({
        userId:event.data.data.id,state,eventId:eventId.data,
        eventAt:new Date(occurred.success ? occurred.data.timestamp : timestamp.data*1000),
      });
      if (event.data.type==='user.updated' && event.data.data.password_last_updated_at)
        await options.onPasswordChanged?.(event.data.data.id,event.data.data.password_last_updated_at);
      if (kind.data.type==='user.deleted') await service.schedule(event.data.data.id,true);
      return c.json({received:true});
    }
    catch(error:unknown) { logEvent('ERROR','clerk.user_lifecycle_webhook_failed',{clerkUserId:event.data.data.id,clerkEventType:kind.data.type,...describeDeletionFailure(error)}); return c.json(unavailable(),503); }
  });
  return app;
}
