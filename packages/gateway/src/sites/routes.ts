import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { join, sep } from 'node:path';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { SiteAccessLinkCreateRequestSchema, SiteAccessLinksQuerySchema, SiteIdSchema, SiteMetadataSchema, SitePublishRequestSchema, SiteSubmissionsQuerySchema, SiteRollbackSchema, SitePublishingSchema, SiteSlugAvailabilityQuerySchema, type SiteRecord, SiteEmailInvitationCreateRequestSchema, SiteEmailInvitationMutationRequestSchema, SiteEmailInvitationListQuerySchema, SiteInvitationAuditCursorSchema, SiteSocialUpdateSchema } from '@matrix-os/contracts';
import { requireRequestPrincipal, isRequestPrincipalError } from '../request-principal.js';
import { resolveAppBySlug } from '../app-runtime/app-index.js';
import { BuildOrchestrator } from '../app-runtime/build-orchestrator.js';
import { withAppBuildLock } from '../app-runtime/build-lock.js';
import { BuildError } from '../app-runtime/errors.js';
import { parseManifest, requiresPrebuiltArtifacts, type AppManifest } from '../app-runtime/manifest-schema.js';
import { collectSiteFiles, collectStoreReleaseFiles, storeReleaseAssets, UnverifiedAssetsError, type SiteFile, type StoreReleaseAsset } from './bundle.js';
import { readInstallRecord } from '../store/community-installer.js';
import { SitePlatformError, type SitePlatformClient } from './platform-client.js';
import { createPublicationDeadline } from './publish-deadline.js';
import type { SiteSubmissionRepository } from './submission-repository.js';
const Slug=z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const Paging=SiteSubmissionsQuerySchema;
const MAX_PUBLISH_MANIFEST_BYTES=1024*1024;
interface AppDirectoryBinding {path:string;dev:bigint;ino:bigint}
function publicationInputs(manifest:AppManifest){
 return {slug:manifest.slug,runtime:manifest.runtime,runtimeVersion:manifest.runtimeVersion,
  scope:manifest.scope,build:manifest.build,prebuilt:requiresPrebuiltArtifacts(manifest),publishing:SitePublishingSchema.parse(manifest.publishing??{})};
}
const StoreProvenance=z.object({store:z.object({listingId:z.string(),versionId:z.string()})});
/**
 * The public files of a Store install: the ones its install record lists for the installed release.
 * Null when no record vouches for this release; the app folder is never used in its place.
 */
async function storeReleasePublicAssets(homePath:string,manifest:AppManifest):Promise<StoreReleaseAsset[]|null>{
 const from=StoreProvenance.safeParse(manifest.installed_from).data?.store;
 if(!from)return null;
 let record;
 try{record=await readInstallRecord(homePath,manifest.slug);}
 catch(error){if(error instanceof SyntaxError)return null;throw error;}
 if(!record||record.listingId!==from.listingId||record.versionId!==from.versionId||!Object.keys(record.files).length)return null;
 return storeReleaseAssets(record.files,manifest.runtime==='static'?null:'dist');
}
async function sameAppDirectory(appDir:string,binding:AppDirectoryBinding):Promise<boolean>{
 if(await realpath(appDir)!==binding.path)return false;
 const current=await stat(binding.path,{bigint:true});
 return current.isDirectory()&&current.dev===binding.dev&&current.ino===binding.ino;
}
/** Read the actual file, never the app-index cache, at both asynchronous boundaries. */
async function livePublicationMatches(appDir:string,binding:AppDirectoryBinding,expected:AppManifest):Promise<boolean>{
 try{
  if(!await sameAppDirectory(appDir,binding))return false;
  // Nonblocking open lets the regular-file check reject FIFOs before any read can wait.
  const handle=await open(join(binding.path,'matrix.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let raw:string;
  try{
   const info=await handle.stat();if(!info.isFile()||info.size>MAX_PUBLISH_MANIFEST_BYTES)return false;
   const chunks:Buffer[]=[];let bytes=0;
   // The inclusive end also detects growth beyond the cap after stat().
   const stream=handle.createReadStream({start:0,end:MAX_PUBLISH_MANIFEST_BYTES,autoClose:false,signal:AbortSignal.timeout(5000)});
   for await(const chunk of stream){bytes+=chunk.length;if(bytes>MAX_PUBLISH_MANIFEST_BYTES)return false;chunks.push(chunk);}
   raw=Buffer.concat(chunks,bytes).toString('utf8');
  }finally{await handle.close();}
  const parsed=await parseManifest(JSON.parse(raw));
  return parsed.ok&&isDeepStrictEqual(publicationInputs(parsed.manifest),publicationInputs(expected))&&await sameAppDirectory(appDir,binding);
 }catch(error){console.warn('[sites] Manifest revalidation failed',error instanceof Error?error.name:'UnknownError');return false;}
}
export interface SiteRouteOptions {homePath:string;ownerIds:readonly string[];platform:SitePlatformClient|null;submissions:SiteSubmissionRepository|null;build?:Pick<BuildOrchestrator,'buildWithSnapshot'>}
export function createSiteRoutes(options:SiteRouteOptions):Hono {
 const app=new Hono(),build=options.build??new BuildOrchestrator({concurrency:1});let activeBuilds=0;
 const base='/api/apps/:slug/site',limit=bodyLimit({maxSize:16*1024,onError:c=>c.json({error:'Too many requests'},413)});
 async function owner(c:Context):Promise<Response|undefined>{
  const slug=Slug.safeParse(c.req.param('slug'));if(!slug.success)return c.json({error:'Invalid request'},400);
  try{const principal=requireRequestPrincipal(c);if(!options.ownerIds.length)return c.json({error:'Site unavailable'},503);if(!options.ownerIds.includes(principal.userId))return c.json({error:'Forbidden'},403);}
  catch(error){if(isRequestPrincipalError(error))return c.json({error:'Unauthorized'},401);throw error;}
  if(!options.platform)return c.json({error:'Site unavailable'},503);
 }
 app.use(base,async(c,next)=>{const error=await owner(c);if(error)return error;await next();});
 app.use(base+'/*',async(c,next)=>{const error=await owner(c);if(error)return error;await next();});
 app.onError((error,c)=>{console.warn('[sites] Owner request failed',error.name);return c.json({error:'Site unavailable'},503);});
 async function call(c:Context,method:string,body?:unknown,child='',signal?:AbortSignal,deadlineAt?:number):Promise<Response>{
  try{const site=await (signal?options.platform!.request(c.req.param('slug')!,method,body,child,signal,deadlineAt):options.platform!.request(c.req.param('slug')!,method,body,child));return site?c.json(site):c.json({error:'Site not found'},404);}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===409?'Site changed; reload and try again':error.status===400?'Invalid request':error.status===410?'One-time links are no longer available':'Site unavailable'},error.status);throw error;}
 }
 async function body<T>(c:Context,schema:z.ZodType<T>){try{return schema.safeParse(await c.req.json());}catch(error){if(error instanceof SyntaxError)return {success:false as const};throw error;}}
 app.get(base,c=>call(c,'GET'));
 app.get(base+'/email-invitation-capabilities',async c=>{
  c.header('Cache-Control','no-store');
  if(Object.keys(c.req.query()).length)return c.json({error:'Invalid request'},400);
  const capability=options.platform?.emailInvitationCapabilities;
  if(!capability)return c.json({privateEmailInvitations:false});
  try{return c.json(await capability(c.req.param('slug')!,c.req.raw.signal));}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:'Site unavailable'},503);throw error;}
 });
 // What a publish would share, for the owner to see first. Only a Store release has a fixed list.
 app.get(base+'/publish-files',async c=>{
  c.header('Cache-Control','no-store');
  const resolved=await resolveAppBySlug(join(options.homePath,'apps'),c.req.param('slug')!);if(!resolved.ok)return c.json({error:'App not found'},404);
  const {manifest}=resolved.entry;
  if(!requiresPrebuiltArtifacts(manifest))return c.json({verifiedFileCount:null});
  try{return c.json({verifiedFileCount:(await storeReleasePublicAssets(options.homePath,manifest))?.length??null});}
  catch(error){console.warn('[sites] Store release assets unavailable',error instanceof Error?error.name:'UnknownError');return c.json({verifiedFileCount:null});}
 });
 app.post(base,bodyLimit({maxSize:80*1024,onError:c=>c.json({error:'Too many requests'},413)}),async c=>{
  const parsed=await body(c,SitePublishRequestSchema);if(!parsed.success)return c.json({error:'Invalid request'},400);
  if(activeBuilds>=4)return c.json({error:'Too many requests'},429);
  activeBuilds++;
  const deadline=createPublicationDeadline(c.req.raw.signal);
  let pendingBuild:Promise<unknown>|undefined;
  try{
   deadline.check();
   const resolved=await resolveAppBySlug(join(options.homePath,'apps'),c.req.param('slug'));if(!resolved.ok)return c.json({error:'App not found'},404);
   const {manifest,appDir}=resolved.entry;
   const [appsReal,appReal]=await Promise.all([realpath(join(options.homePath,'apps')),realpath(appDir)]);
   if(!appReal.startsWith(appsReal+sep))return c.json({error:'Site changed; reload and try again'},409);
   const info=await stat(appReal,{bigint:true}),binding={path:appReal,dev:info.dev,ino:info.ino};
   const prebuilt=requiresPrebuiltArtifacts(manifest);
   if(manifest.scope!=='personal'||(prebuilt?manifest.runtime==='node':manifest.runtime!=='vite'||!manifest.build))return c.json({error:'App needs a public build'},400);
   const config=SitePublishingSchema.parse(manifest.publishing??{});
   if(config.forms.length&&!options.submissions)return c.json({error:'Site unavailable'},503);
   const {reviewedConfig,...metadata}=parsed.data as z.infer<typeof SitePublishRequestSchema>;
   if(!isDeepStrictEqual(config,reviewedConfig))return c.json({error:'Site changed; reload and try again'},409);
   type Snapshot={ok:true;files:SiteFile[]}|{ok:false;reason:'changed'|'artifacts'|'unverified'};
   deadline.check();
   // Queueing, install, build, capture and activation share the publication
   // deadline. BuildOrchestrator applies the manifest timeout independently to
   // each install/build command within that overall budget.
   const buildDeadlineAt=deadline.deadlineAt;
   const capture=async():Promise<Snapshot>=>{
    deadline.check();
    if(!await livePublicationMatches(appDir,binding,manifest))return {ok:false,reason:'changed'};
    let files:SiteFile[];
    try{
     if(prebuilt){
      // A Store install publishes its recorded release files, never whatever the folder holds now.
      const assets=await storeReleasePublicAssets(options.homePath,manifest);
      if(!assets)return {ok:false,reason:'unverified'};
      files=await collectStoreReleaseFiles(binding.path,assets);
     }else files=await collectSiteFiles(binding.path,manifest.build!.output);
    }
    catch(error){console.warn('[sites] Production artifact rejected',error instanceof Error?error.name:'UnknownError');return {ok:false,reason:error instanceof UnverifiedAssetsError?'unverified':'artifacts'};}
    deadline.check();
    if(!await livePublicationMatches(appDir,binding,manifest))return {ok:false,reason:'changed'};
    deadline.check();
    return {ok:true,files};
   };
   const building=prebuilt
    ? withAppBuildLock(appDir,async()=>({ok:true as const,snapshot:await capture()}),{deadlineAt:buildDeadlineAt})
      .catch((error:unknown)=>{if(error instanceof BuildError)return {ok:false as const,error};throw error;})
    : build.buildWithSnapshot(manifest.slug,appDir,{deadlineAt:buildDeadlineAt},capture);
   pendingBuild=building;
   const result=await deadline.wait(building);
   if(!result.ok)return c.json({error:'App needs a public build',...(result.error?.code==='prebuilt_required'?{code:'prebuilt_required'}:{})},400);
   if(!result.snapshot.ok)return result.snapshot.reason==='changed'?c.json({error:'Site changed; reload and try again'},409):c.json({error:'App needs a public build',...(result.snapshot.reason==='unverified'?{code:'unverified_assets'}:prebuilt?{code:'prebuilt_required'}:{})},400);
   // Captured bytes no longer depend on dist, so transport runs after ownership releases.
   deadline.check();
   return await call(c,'POST',{title:manifest.name,description:manifest.description??'',...metadata,config,files:result.snapshot.files},'',deadline.signal,deadline.deadlineAt);
  }finally{
   deadline.dispose();
   if(pendingBuild)void pendingBuild.then(()=>{activeBuilds--;},error=>{console.warn('[sites] Publication build failed',error instanceof Error?error.name:'UnknownError');activeBuilds--;});
   else activeBuilds--;
  }
 });
 app.patch(base,limit,async c=>{const parsed=await body(c,SiteMetadataSchema);return parsed.success?call(c,'PATCH',parsed.data):c.json({error:'Invalid request'},400);});
 app.delete(base,limit,async c=>{const parsed=await body(c,z.object({baseRevision:z.number().int().min(0)}));return parsed.success?call(c,'DELETE',parsed.data):c.json({error:'Invalid request'},400);});
 app.post(base+'/rollback',limit,async c=>{const parsed=await body(c,SiteRollbackSchema);return parsed.success?call(c,'POST',parsed.data,'/rollback'):c.json({error:'Invalid request'},400);});
 app.get(base+'/access-links',async c=>{
  const parsed=SiteAccessLinksQuerySchema.safeParse(c.req.query());if(!parsed.success)return c.json({error:'Invalid request'},400);
  try{return c.json(await options.platform!.accessLinks(c.req.param('slug')!,parsed.data));}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===400?'Invalid request':'Site unavailable'},error.status);throw error;}
 });
 app.get(base+'/slug-availability',async c=>{
  const parsed=SiteSlugAvailabilityQuerySchema.safeParse(c.req.query());if(!parsed.success)return c.json({error:'Invalid request'},400);
  try{return c.json(await options.platform!.slugAvailability(c.req.param('slug')!,parsed.data.slug,c.req.raw.signal));}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===400?'Invalid request':'Site unavailable'},error.status===400?400:503);throw error;}
 });
 async function social(c:Context,update?:z.infer<typeof SiteSocialUpdateSchema>):Promise<Response>{
  try{const slug=c.req.param('slug')!;return c.json(await (update===undefined?options.platform!.social(slug):options.platform!.social(slug,update)));}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===404?'Site not found':error.status===400?'Invalid request':'Site unavailable'},error.status===404||error.status===400?error.status:503);throw error;}
 }
 app.get(base+'/social',c=>social(c));
 app.patch(base+'/social',limit,async c=>{const parsed=await body(c,SiteSocialUpdateSchema);return parsed.success?social(c,parsed.data):c.json({error:'Invalid request'},400);});
 app.post(base+'/access-links',limit,async c=>{
  const parsed=await body(c,SiteAccessLinkCreateRequestSchema);if(!parsed.success)return c.json({error:'Invalid request'},400);
  try{return c.json(await options.platform!.createAccessLink(c.req.param('slug')!,parsed.data));}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===409?'Site changed; reload and try again':error.status===400?'Invalid request':error.status===410?'One-time links are no longer available':'Site unavailable'},error.status);throw error;}
 });
 app.delete(base+'/access-links/:linkId',limit,async c=>{
  const linkId=SiteIdSchema.safeParse(c.req.param('linkId'));if(!linkId.success)return c.json({error:'Invalid request'},400);
  try{await options.platform!.revokeAccessLink(c.req.param('slug')!,linkId.data);return c.json({ok:true});}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===400?'Invalid request':'Site unavailable'},error.status);throw error;}
 });
 const emailMutationLimit=bodyLimit({maxSize:2048,onError:c=>c.json({error:'Invalid request'},413)});
 const emailCreateLimit=bodyLimit({maxSize:32*1024,onError:c=>c.json({error:'Invalid request'},413)});
 async function emailCall<T>(c:Context,work:()=>Promise<T>):Promise<Response>{
  try{return c.json(await work());}
  catch(error){if(error instanceof SitePlatformError)return c.json({error:error.status===409?'Site changed; reload and try again':error.status===400?'Invalid request':'Site unavailable'},error.status);throw error;}
 }
 app.get(base+'/invitations',async c=>{
  const parsed=SiteEmailInvitationListQuerySchema.safeParse(c.req.query());
  if(!parsed.success)return c.json({error:'Invalid request'},400);
  return emailCall(c,()=>options.platform!.listEmailInvitations(c.req.param('slug')!,parsed.data));
 });
 app.post(base+'/invitations',emailCreateLimit,async c=>{
  const parsed=await body(c,SiteEmailInvitationCreateRequestSchema);
  if(!parsed.success)return c.json({error:'Invalid request'},400);
  return emailCall(c,()=>options.platform!.createEmailInvitations(c.req.param('slug')!,parsed.data));
 });
 app.get(base+'/invitations/audit',async c=>{
  const parsed=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),
   cursor:SiteInvitationAuditCursorSchema.optional()}).strict().safeParse(c.req.query());
  if(!parsed.success)return c.json({error:'Invalid request'},400);
  return emailCall(c,()=>options.platform!.emailInvitationAudit(c.req.param('slug')!,parsed.data));
 });
 app.post(base+'/invitations/:invitationId/resend',emailMutationLimit,async c=>{
  const id=SiteIdSchema.safeParse(c.req.param('invitationId'));
  const parsed=await body(c,SiteEmailInvitationMutationRequestSchema);
  if(!id.success||!parsed.success)return c.json({error:'Invalid request'},400);
  return emailCall(c,()=>options.platform!.resendEmailInvitation(c.req.param('slug')!,id.data,parsed.data));
 });
 app.delete(base+'/invitations/:invitationId',emailMutationLimit,async c=>{
  const id=SiteIdSchema.safeParse(c.req.param('invitationId'));
  const parsed=await body(c,SiteEmailInvitationMutationRequestSchema);
  if(!id.success||!parsed.success)return c.json({error:'Invalid request'},400);
  return emailCall(c,()=>options.platform!.revokeEmailInvitation(c.req.param('slug')!,id.data,parsed.data));
 });
 async function publication(c:Context):Promise<SiteRecord|null>{return options.platform!.request(c.req.param('slug')!,'GET');}
 app.get(base+'/submissions',async c=>{
  const parsed=Paging.safeParse(c.req.query());if(!parsed.success)return c.json({error:'Invalid request'},400);
  if(!options.submissions)return c.json({error:'Submission unavailable'},503);const site=await publication(c);if(!site)return c.json({error:'Site not found'},404);
  const result=await options.submissions.list(site.id,c.req.param('slug')!,parsed.data.limit,parsed.data.cursor??null);return c.json({submissions:result.items,nextCursor:result.nextCursor});
 });
 app.get(base+'/submissions/export',async c=>{
  const parsed=Paging.safeParse(c.req.query());if(!parsed.success)return c.json({error:'Invalid request'},400);
  if(!options.submissions)return c.json({error:'Submission unavailable'},503);const site=await publication(c);if(!site)return c.json({error:'Site not found'},404);
  const result=await options.submissions.list(site.id,c.req.param('slug')!,parsed.data.limit,parsed.data.cursor??null);c.header('Content-Disposition','attachment; filename="submissions.json"');return c.json({submissions:result.items,nextCursor:result.nextCursor});
 });
 app.delete(base+'/submissions/:id',limit,async c=>{
  const parsed=z.uuid().safeParse(c.req.param('id'));if(!parsed.success)return c.json({error:'Invalid request'},400);
  if(!options.submissions)return c.json({error:'Submission unavailable'},503);const site=await publication(c);if(!site)return c.json({error:'Site not found'},404);
  const deleted=await options.submissions.delete(site.id,c.req.param('slug')!,parsed.data);return deleted?c.json({ok:true}):c.json({error:'Submission not found'},404);
 });
 return app;
}
