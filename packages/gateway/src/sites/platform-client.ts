import { SITE_ALLOWLIST_READINESS_VERSION, SITE_MANAGEMENT_CONTRACT_VERSION, SITE_MANAGEMENT_CONTRACT_VERSION_HEADER, SITE_PUBLISH_TIMEOUT_MS, SiteAccessLinkCreateResponseSchema, SiteAccessLinksQuerySchema, SiteAccessLinksResponseSchema, SiteRecordSchema, SiteSlugAvailabilitySchema, type SiteAccessLinkCreateResponse, type SiteAccessLinksResponse, type SiteRecord, type SiteSlugAvailability, SiteEmailInvitationReadinessSchema, SiteEmailInvitationCreateResponseSchema, SiteEmailInvitationMutationResponseSchema, SiteEmailInvitationPageSchema, SiteInvitationAuditPageSchema, SiteSocialSettingsSchema, type SiteSocialSettings, type SiteSocialUpdate } from '@matrix-os/contracts';
import { z } from 'zod/v4';
// 410: platform refused a retired capability (one-time links, ENG-490); relayed with generic copy only.
export class SitePlatformError extends Error{constructor(readonly status:400|404|409|410|503){super('Publishing request failed');}}
export interface SitePlatformClient {
 request(slug:string,method:string,body?:unknown,child?:string,signal?:AbortSignal,deadlineAt?:number):Promise<SiteRecord|null>;
 accessLinks(slug:string,query?:{limit?:number;cursor?:string}):Promise<SiteAccessLinksResponse>;
 createAccessLink(slug:string,body:{baseRevision:number}):Promise<SiteAccessLinkCreateResponse>;
 revokeAccessLink(slug:string,linkId:string):Promise<void>;
 slugAvailability(slug:string,friendlySlug:string,signal?:AbortSignal):Promise<SiteSlugAvailability>;
 emailInvitationCapabilities?(slug:string,signal?:AbortSignal):Promise<z.infer<typeof SiteEmailInvitationReadinessSchema>>;
 listEmailInvitations(slug:string,query:{limit:number;cursor?:string}):Promise<z.infer<typeof SiteEmailInvitationPageSchema>>;
 createEmailInvitations(slug:string,body:{baseRevision:number;emailAddresses:string[]}):Promise<z.infer<typeof SiteEmailInvitationCreateResponseSchema>>;
 resendEmailInvitation(slug:string,id:string,body:{baseRevision:number;invitationRevision:number}):Promise<z.infer<typeof SiteEmailInvitationMutationResponseSchema>>;
 revokeEmailInvitation(slug:string,id:string,body:{baseRevision:number;invitationRevision:number}):Promise<z.infer<typeof SiteEmailInvitationMutationResponseSchema>>;
 emailInvitationAudit(slug:string,query:{limit:number;cursor?:string}):Promise<z.infer<typeof SiteInvitationAuditPageSchema>>;
 /** Link-preview settings: read without an update, replace with one. */
 social(slug:string,update?:SiteSocialUpdate):Promise<SiteSocialSettings>;
}
export function createSitePlatformClient(options:{url:string;token:string;handle:string;runtimeSlot?:string}):SitePlatformClient{
 const base=new URL(options.url);if(!['https:','http:'].includes(base.protocol)||base.username||base.password)throw new Error('Invalid site platform configuration');
 async function request<T>(slug:string,method:string,body:unknown,child:string,signal:AbortSignal|undefined,deadlineAt:number|undefined,schema:z.ZodType<T>,missingIsNull=false,contractVersion=SITE_MANAGEMENT_CONTRACT_VERSION):Promise<T|null>{
  const target=new URL('/internal/containers/'+encodeURIComponent(options.handle)+'/sites/'+encodeURIComponent(slug)+child,base);if(options.runtimeSlot)target.searchParams.set('runtimeSlot',options.runtimeSlot);
  try{
   if(signal?.aborted)throw new SitePlatformError(503);
   // Existing publication/rollback paths retain their reviewed 30s budget;
   // invitation mutations use the ordinary 10s management deadline.
   let timeoutMs=method==='POST'&&(child===''||child==='/rollback')?30000:10000;
   if(deadlineAt!==undefined){
    const remaining=deadlineAt-Date.now();
    if(method!=='POST'||child!==''||!Number.isSafeInteger(deadlineAt)||remaining<=0||remaining>SITE_PUBLISH_TIMEOUT_MS)throw new SitePlatformError(503);
    timeoutMs=remaining;
   }
   const timeout=AbortSignal.timeout(timeoutMs);
   const response=await fetch(target,{method,headers:{authorization:'Bearer '+options.token,'content-type':'application/json',[SITE_MANAGEMENT_CONTRACT_VERSION_HEADER]:contractVersion,...(deadlineAt===undefined?{}:{'x-matrix-site-deadline':String(deadlineAt)})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:signal?AbortSignal.any([signal,timeout]):timeout,redirect:'error'});
   if(response.status===404&&method==='GET'&&missingIsNull){await response.body?.cancel();return null;}
   if(!response.ok){await response.body?.cancel();throw new SitePlatformError(response.status===409?409:response.status===400?400:response.status===404?404:response.status===410?410:503);}
   // Bound streamed upstream response; Content-Length alone is not sufficient.
   const reader=response.body?.getReader();if(!reader)throw new SitePlatformError(503);const chunks:Uint8Array[]=[];let size=0;
   try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>512*1024){await reader.cancel();throw new SitePlatformError(503);}chunks.push(part.value);}}finally{reader.releaseLock();}
   return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }catch(error){if(error instanceof SitePlatformError)throw error;console.warn('[sites] Platform request failed',error instanceof Error?error.name:'UnknownError');throw new SitePlatformError(503);}
 }
 return {
  request:(slug,method,body,child='',signal,deadlineAt)=>request(slug,method,body,child,signal,deadlineAt,SiteRecordSchema,true),
  accessLinks:async(slug,query={})=>{const parsed=SiteAccessLinksQuerySchema.parse(query);const params=new URLSearchParams({limit:String(parsed.limit)});if(parsed.cursor)params.set('cursor',parsed.cursor);return request(slug,'GET',undefined,`/access-links?${params}`,undefined,undefined,SiteAccessLinksResponseSchema) as Promise<SiteAccessLinksResponse>;},
  createAccessLink:async(slug,body)=>request(slug,'POST',body,'/access-links',undefined,undefined,SiteAccessLinkCreateResponseSchema) as Promise<SiteAccessLinkCreateResponse>,
  revokeAccessLink:async(slug,linkId)=>{await request(slug,'DELETE',undefined,'/access-links/'+encodeURIComponent(linkId),undefined,undefined,z.object({ok:z.literal(true)}).strict());},
  slugAvailability:async(slug,friendlySlug,signal)=>request(slug,'GET',undefined,`/slug-availability?${new URLSearchParams({slug:friendlySlug})}`,signal,undefined,SiteSlugAvailabilitySchema) as Promise<SiteSlugAvailability>,
  emailInvitationCapabilities:async(slug,signal)=>request(slug,'GET',undefined,
   '/email-invitation-capabilities',signal,undefined,SiteEmailInvitationReadinessSchema,false,SITE_ALLOWLIST_READINESS_VERSION) as Promise<z.infer<typeof SiteEmailInvitationReadinessSchema>>,
  listEmailInvitations:async(slug,query)=>request(slug,'GET',undefined,
   `/invitations?limit=${query.limit}${query.cursor?'&cursor='+encodeURIComponent(query.cursor):''}`,
   undefined,undefined,SiteEmailInvitationPageSchema) as Promise<z.infer<typeof SiteEmailInvitationPageSchema>>,
  createEmailInvitations:async(slug,body)=>request(slug,'POST',body,'/invitations',undefined,undefined,
   SiteEmailInvitationCreateResponseSchema) as Promise<z.infer<typeof SiteEmailInvitationCreateResponseSchema>>,
  resendEmailInvitation:async(slug,id,body)=>request(slug,'POST',body,
   '/invitations/'+encodeURIComponent(id)+'/resend',undefined,undefined,
   SiteEmailInvitationMutationResponseSchema) as Promise<z.infer<typeof SiteEmailInvitationMutationResponseSchema>>,
  revokeEmailInvitation:async(slug,id,body)=>request(slug,'DELETE',body,
   '/invitations/'+encodeURIComponent(id),undefined,undefined,
   SiteEmailInvitationMutationResponseSchema) as Promise<z.infer<typeof SiteEmailInvitationMutationResponseSchema>>,
  emailInvitationAudit:async(slug,query)=>request(slug,'GET',undefined,
   `/invitations/audit?limit=${query.limit}${query.cursor?'&cursor='+encodeURIComponent(query.cursor):''}`,
   undefined,undefined,SiteInvitationAuditPageSchema) as Promise<z.infer<typeof SiteInvitationAuditPageSchema>>,
  social:async(slug,update)=>request(slug,update===undefined?'GET':'PATCH',update,'/social',undefined,undefined,SiteSocialSettingsSchema) as Promise<SiteSocialSettings>,
 };
}
