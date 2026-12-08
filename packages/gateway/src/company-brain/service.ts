import { authorizeDeletedBrainOwnerData, ownerDataScopeAvailable, type BrainOwnerAvailability } from "./owner-data.js";
import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { SlackBridgeEnvelopeSchema } from "@matrix-os/contracts/slack-bridge";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { AuthorizedCollaborationContext, CollaborationAction, CollaborationAuthority } from "../collaboration/authority.js";
import { fenceSharedChatAuthority } from "../collaboration/shared-chat-authority.js";
import type { OwnerCollaborationDatabase } from "../collaboration/database.js";
import type { CompanyBrainDatabase, CompanyBrainDocumentsTable } from "./database.js";
import { BrainRevisionSchema, BrainScopeIdSchema, BrainSourceIdSchema, PublishBrainSourceSchema, SearchBrainSchema, type PublishBrainSource, type SearchBrain } from "./schemas.js";

/** Exactly the fields of one message addressed to Matrix (or Matrix's reply); strict, so context fields are refused. */
export const CaptureMatrixMessageSchema = z.object({
  approval: z.object({ ownerId: z.string().max(256), organizationId: z.string().max(256), scopeId: BrainScopeIdSchema }).strict(),
  ...SlackBridgeEnvelopeSchema.shape.event.pick({ appId: true, teamId: true, channelId: true, eventId: true, ts: true, threadTs: true }).shape,
  kind: z.enum(["dm", "mention", "thread_reply", "matrix_reply"]),
  text: z.string().min(1).max(8_000),
}).strict();
export type CaptureMatrixMessage = z.infer<typeof CaptureMatrixMessageSchema>;

export class CompanyBrainError extends Error {
  constructor(readonly code: "not_found" | "forbidden" | "conflict" | "capacity") {
    super("Company Brain request failed");
    this.name = "CompanyBrainError";
  }
}
export interface BrainCitation {
  sourceId: string;
  incarnation: string;
  audienceScopeId: string;
  title: string;
  permalink: string;
  revision: number;
  sourceUpdatedAt: string;
  publishedAt: string;
  updatedAt: string;
  provenance: "manually_published" | "slack_thread";
}
export interface BrainSearchResult extends BrainCitation { excerpt: string }
export interface BrainEvidenceProof {sourceId:string;incarnation:string;revision:number}
export interface CompanyBrainOptions {
  db: Kysely<CompanyBrainDatabase>;
  authority: Pick<CollaborationAuthority, "authorize" | "organizationPrecondition">;
  ownerId: string;
  now?: () => Date;
  maxDocumentsPerScope?: number;
}
const MAX_SCOPE_BYTES = 8 * 1024 * 1024;
const MAX_RETRIEVAL_CHARS = 16_000;
type SourceAudience = "shared" | Pick<AuthorizedCollaborationContext, "actorId">;

/** Company context hosted by an individual owner; this is not organization-owned runtime provisioning. */
export class CompanyBrainService {
  private readonly now: () => Date;
  private readonly maxDocuments: number;
  constructor(private readonly options: CompanyBrainOptions) {
    this.now = options.now ?? (() => new Date());
    this.maxDocuments = options.maxDocumentsPerScope ?? 1000;
    if (!options.ownerId || !Number.isInteger(this.maxDocuments) || this.maxDocuments < 1 || this.maxDocuments > 1000) {
      throw new Error("Invalid Company Brain configuration");
    }
  }

  private async authorize(scopeId: string, actorId: string, action: CollaborationAction, ownerOnly = false) {
    BrainScopeIdSchema.parse(scopeId);
    const context = await this.options.authority.authorize({ scopeId, actorId, action });
    if (context.scopeId !== scopeId || context.actorId !== actorId || context.ownerId !== this.options.ownerId
      || !context.organizationId || (ownerOnly && (context.ownerId !== actorId || context.role !== "owner"))) {
      throw new CompanyBrainError("forbidden");
    }
    return context;
  }

  private async authorizeOwnerData(scopeId: string, actorId: string, action: "read" | "publish_snapshot") {
    BrainScopeIdSchema.parse(scopeId);
    const deleted = await authorizeDeletedBrainOwnerData({ db: this.options.db, ownerId: this.options.ownerId, scopeId,
      actorId, action, organizationPrecondition: this.options.authority.organizationPrecondition, now: this.now });
    return { context: deleted ?? await this.authorize(scopeId, actorId, action, true), deleted: deleted !== undefined };
  }

  private async binding(context: AuthorizedCollaborationContext, db: Kysely<CompanyBrainDatabase> | Transaction<CompanyBrainDatabase>) {
    const bound = await db.selectFrom("company_brain_scopes").selectAll().where("scope_id", "=", context.scopeId).executeTakeFirst();
    if (bound && (bound.organization_id !== context.organizationId || bound.owner_id !== context.ownerId
      || bound.resource_kind !== context.resourceKind || bound.resource_id !== context.resourceId)) {
      throw new CompanyBrainError("forbidden");
    }
    return bound;
  }

  /** Recheck live authority before returning derived data; no cached membership or read proof is accepted. */
  private async recheck(context: AuthorizedCollaborationContext, ownerOnly = false) {
    const current = await this.authorize(context.scopeId, context.actorId, context.capability, ownerOnly);
    if (current.authEpoch !== context.authEpoch || current.membershipEvidenceEpoch !== context.membershipEvidenceEpoch
      || current.authorityRuntimeId !== context.authorityRuntimeId || current.authorityGeneration !== context.authorityGeneration
      || current.resourceId !== context.resourceId || current.organizationId !== context.organizationId
      || current.ownerId !== context.ownerId) throw new CompanyBrainError("forbidden");
    await this.binding(current, this.options.db);
  }

  /** Apply the sender filter before restricted rows enter any read or ranking query. */
  private sources(db: Kysely<CompanyBrainDatabase>, scopeId: string, audience?: SourceAudience) {
    const documents = db.selectFrom("company_brain_documents").selectAll().where("scope_id", "=", scopeId);
    if (audience === "shared") return db.selectFrom(documents.where("audience_actor_id", "is", null).as("sources"));
    let captures = db.selectFrom("company_brain_sender_captures").selectAll().where("scope_id", "=", scopeId);
    if (audience) captures = captures.where("audience_actor_id", "=", audience.actorId);
    return db.selectFrom(documents.unionAll(captures).as("sources"));
  }

  /** Authority callbacks can outlive a source erasure; validate loaded content after they settle. */
  private async assertCurrentSources(scopeId:string,rows:Array<Pick<Selectable<CompanyBrainDocumentsTable>,"source_id"|"incarnation"|"revision">>,db: Kysely<CompanyBrainDatabase> | Transaction<CompanyBrainDatabase> = this.options.db,audience?:SourceAudience) {
    if(!rows.length) return;
    if(rows.length>1000) throw new CompanyBrainError("capacity");
    const current=await this.sources(db, scopeId, audience).select(["source_id","incarnation","revision"])
      .where("source_id","in",rows.map(row=>row.source_id)).where("deleted_at","is",null).execute();
    if(rows.some(row=>!current.some(source=>source.source_id===row.source_id
      && source.incarnation===row.incarnation && source.revision===row.revision))) throw new CompanyBrainError("forbidden");
  }

  /** Remote organization evidence cannot be locked in the owner's database; refresh it before the local write fence. */
  private async recheckOrganization(context: AuthorizedCollaborationContext) {
    // Project-owner access is intentionally independent of the organization service. Non-owner
    // project access and every standalone share carry evidence that must still match exactly.
    if (context.actorId === context.ownerId && context.membershipEvidenceEpoch === undefined) return;
    const evidence=await this.options.authority.organizationPrecondition.require({organizationId:context.organizationId,actorId:context.actorId});
    if(evidence.membershipEpoch!==context.membershipEvidenceEpoch) throw new CompanyBrainError("forbidden");
  }

  private async fenceOwner(context: AuthorizedCollaborationContext,trx: Transaction<CompanyBrainDatabase>,mode: BrainOwnerAvailability = "shared") {
    // Project assignment locks its parent before the Chat; all Brain writes follow that order.
    const membership=await trx.selectFrom("collaboration_scopes").selectAll()
      .where("id","=",context.membershipScopeId).forUpdate().executeTakeFirst();
    const scope=membership?.id===context.scopeId ? membership : await trx.selectFrom("collaboration_scopes").selectAll()
      .where("id","=",context.scopeId).forUpdate().executeTakeFirst();
    const member=await trx.selectFrom("collaboration_members").selectAll().where("scope_id","=",context.membershipScopeId)
      .where("actor_id","=",context.ownerId).forUpdate().executeTakeFirst();
    if(!scope || !membership || !member || context.actorId!==context.ownerId
      || !ownerDataScopeAvailable(scope,mode) || !ownerDataScopeAvailable(membership,mode)
      || (mode==="deleted" && (scope.lifecycle!=="deleted" || scope.deleted_at===null))
      || scope.owner_type!=="personal" || membership.owner_type!=="personal" || scope.owner_id!==context.ownerId
      || scope.resource_id!==context.resourceId || scope.kind!==context.resourceKind || scope.organization_id!==context.organizationId
      || scope.authority_runtime_id!==context.authorityRuntimeId || Number(scope.authority_generation)!==context.authorityGeneration
      || membership.owner_id!==context.ownerId || membership.organization_id!==context.organizationId
      || membership.authority_runtime_id!==context.authorityRuntimeId || Number(membership.authority_generation)!==context.authorityGeneration
      || (scope.membership_mode==="direct" && (scope.parent_scope_id!==null || membership.id!==scope.id))
      || (scope.membership_mode==="inherited" && (scope.parent_scope_id!==membership.id || membership.kind!=="project"))
      || Number(scope.auth_epoch)!==(context.resourceAuthEpoch ?? context.authEpoch)
      || Number(membership.auth_epoch)!==(context.membershipAuthEpoch ?? context.authEpoch)
      || member.organization_id!==context.organizationId || member.role!=="owner" || member.status!=="accepted" || member.dispositioned_at!==null
      || (member.expires_at!==null && new Date(member.expires_at).getTime()<=this.now().getTime())) throw new CompanyBrainError("forbidden");
    return scope;
  }
  private async fenceRun(context: AuthorizedCollaborationContext,trx: Transaction<CompanyBrainDatabase>) {
    const membership=await trx.selectFrom("collaboration_scopes").selectAll().where("id","=",context.membershipScopeId).forUpdate().executeTakeFirst();
    const scope=await trx.selectFrom("collaboration_scopes").selectAll().where("id","=",context.scopeId).forUpdate().executeTakeFirst();
    // Refuse a reparented Chat before the shared fence could lock a different parent after the Chat.
    if(!scope || !membership || membership.kind!=="project" || scope.membership_mode!=="inherited"
      || scope.parent_scope_id!==membership.id || scope.execution_generation===null
      || scope.execution_eligibility===null) throw new CompanyBrainError("forbidden");
    await fenceSharedChatAuthority(trx as unknown as Transaction<OwnerCollaborationDatabase>,scope,context,context.actorId,"request_ai");
  }

  async publish(scopeId: string, actorId: string, source: PublishBrainSource): Promise<BrainCitation> {
    const input = PublishBrainSourceSchema.parse(source);
    const context = await this.authorize(scopeId, actorId, "publish_snapshot", true);
    // Explicit publication into this scope is required; personal/private sources are never copied automatically.
    if (input.audienceScopeId !== scopeId) throw new CompanyBrainError("forbidden");
    return this.writeSource(context, input, "manually_published");
  }

  /** `audienceActorId`: the only actor who may read the new row; null keeps the scope's audience. */
  private async writeSource(context: AuthorizedCollaborationContext, input: z.output<typeof PublishBrainSourceSchema>, provenance: BrainCitation["provenance"], runContext?: AuthorizedCollaborationContext, audienceActorId: string | null = null) {
    const scopeId=context.scopeId;
    return this.options.db.transaction().execute(async (trx) => {
      await trx.insertInto("company_brain_scopes").values({ scope_id: scopeId, organization_id: context.organizationId, owner_id: context.ownerId,
        resource_kind: context.resourceKind, resource_id: context.resourceId, created_at: this.now() })
        .onConflict((oc) => oc.column("scope_id").doNothing()).execute();
      // One scope lock serializes CAS, admission counts, and erasure.
      await trx.selectFrom("company_brain_scopes").select("scope_id").where("scope_id", "=", scopeId).forUpdate().executeTakeFirstOrThrow();
      await this.recheckOrganization(context);
      if(runContext) await this.recheckOrganization(runContext);
      if(runContext) await this.fenceRun(runContext,trx);
      await this.fenceOwner(context,trx);
      await this.binding(context, trx);
      if (provenance === "slack_thread") {
        const captureHash=createHash("sha256").update(`${scopeId.toLowerCase()}:${input.sourceId}`).digest("hex");
        const erased=await trx.selectFrom("company_brain_erased_captures").select("capture_hash")
          .where("capture_hash","=",captureHash).executeTakeFirst();
        if(erased) throw new CompanyBrainError("conflict");
      }
      const existing = await this.sources(trx, scopeId).selectAll().where("source_id", "=", input.sourceId).executeTakeFirst();
      if (existing && !existing.deleted_at && provenance === "slack_thread") {
        // A replay answers only the sender it was stored for; the row's audience never changes.
        if (existing.provenance !== "slack_thread" || existing.audience_actor_id !== audienceActorId) throw new CompanyBrainError("conflict");
        return citation(existing);
      }
      if ((existing && existing.audience_actor_id !== audienceActorId) || existing?.deleted_at || (existing?.revision ?? 0) !== input.expectedRevision) throw new CompanyBrainError("conflict");
      const usage = await this.sources(trx, scopeId).select([
        sql<string>`count(*)`.as("count"), sql<string>`coalesce(sum(byte_count), 0)`.as("bytes"),
      ]).executeTakeFirstOrThrow();
      const bytes = Buffer.byteLength(input.text, "utf8") + Buffer.byteLength(input.title, "utf8");
      if ((!existing && Number(usage.count) >= this.maxDocuments) || Number(usage.bytes) - (existing?.byte_count ?? 0) + bytes > MAX_SCOPE_BYTES) {
        throw new CompanyBrainError("capacity");
      }
      const now = this.now();
      const values = { title: input.title, text: input.text, permalink: input.permalink, source_updated_at: input.sourceUpdatedAt,
        updated_at: now, revision: input.expectedRevision + 1, byte_count: bytes };
      let row: Selectable<CompanyBrainDocumentsTable>;
      if (existing) {
        const updated = await trx.updateTable("company_brain_documents").set(values).where("scope_id", "=", scopeId)
          .where("source_id", "=", input.sourceId).where("revision", "=", input.expectedRevision).where("deleted_at", "is", null).returningAll().executeTakeFirst();
        if (!updated) throw new CompanyBrainError("conflict");
        row = updated;
      } else {
        const table = audienceActorId === null ? "company_brain_documents" : "company_brain_sender_captures";
        const created = await trx.insertInto(table).values({ ...values, scope_id: scopeId, source_id: input.sourceId,
          published_at: now, provenance, deleted_at: null, audience_actor_id: audienceActorId }).onConflict((oc) => oc.columns(["scope_id", "source_id"]).doNothing()).returningAll().executeTakeFirst();
        if (!created) throw new CompanyBrainError("conflict");
        row = created;
      }
      return citation(row);
    });
  }

  /** Internal transport capability only. No HTTP route lets an editor assert publication consent. */
  async captureSlackMention(sourceScopeId: string, runScopeId: string, actorId: string, raw: {
    approval: {ownerId:string;organizationId:string;scopeId:string}; appId:string;teamId:string;channelId:string;
    eventId:string;ts:string;threadTs?:string;text:string;
  }) {
    const input=z.object({approval:z.object({ownerId:z.string().max(256),organizationId:z.string().max(256),scopeId:BrainScopeIdSchema}).strict(),
      ...SlackBridgeEnvelopeSchema.shape.event.pick({appId:true,teamId:true,channelId:true,eventId:true,ts:true,threadTs:true}).shape,
      text:z.string().min(1).max(32_000)}).strict().parse(raw);
    const owner=await this.authorize(sourceScopeId,this.options.ownerId,"publish_snapshot",true);
    const run=await this.authorize(runScopeId,actorId,"request_ai");
    if (input.approval.ownerId !== owner.ownerId || input.approval.organizationId !== owner.organizationId || input.approval.scopeId !== owner.scopeId
      || owner.resourceKind !== "project" || owner.membershipScopeId !== owner.scopeId || run.resourceKind !== "chat"
      || run.membershipScopeId !== owner.scopeId || run.organizationId !== owner.organizationId || run.ownerId !== owner.ownerId
      || run.authorityRuntimeId !== owner.authorityRuntimeId || run.authorityGeneration !== owner.authorityGeneration) throw new CompanyBrainError("forbidden");
    const sourceId=createHash("sha256").update(JSON.stringify([input.appId,input.teamId,input.channelId,input.eventId])).digest("hex");
    const permalink=`https://app.slack.com/client/${input.teamId}/${input.channelId}/thread/${input.channelId}-${input.threadTs ?? input.ts}`;
    const source=PublishBrainSourceSchema.parse({sourceId,audienceScopeId:sourceScopeId,title:"Slack company thread",text:input.text,permalink,
      sourceUpdatedAt:new Date(Number(input.ts)*1000).toISOString(),expectedRevision:0});
    return this.writeSource(owner,source,"slack_thread",run);
  }

  /**
   * Stores only a message sent to Matrix (a DM to Matrix, the @Matrix mention, a later reply in a
   * thread Matrix has replied in) or Matrix's own reply (spec 2785 C-10, 2026-12-07 Slack decision).
   * The schema is strict: anything carrying channel or thread context is rejected, never stored.
   * Provenance stays `slack_thread` until the contract phase (7E-L2) so older bundles keep booting.
   *
   * Audience (C-11): until a live Slack member list exists, a stored message is readable only by the
   * person who sent it. `actorId` is that sender: the verified Matrix principal the run is authorized
   * for (for Matrix's reply, the person it answered). It is stored on the row and applied on every
   * read (`get`, `search`, `retrieve`, `retrieveForRun`, `verifyEvidence`, `export`), so Project read
   * authority alone never shows a captured message. A DM to Matrix and anything in a direct or group
   * conversation (`D…`/`G…` channel ids) is still refused here and never stored; only messages from
   * a channel the owner bound to the Project (the signed approval) are accepted.
   */
  async captureMatrixMessage(sourceScopeId: string, runScopeId: string, actorId: string, raw: unknown) {
    const input = CaptureMatrixMessageSchema.parse(raw);
    if (input.kind === "dm" || !input.channelId.startsWith("C")) throw new CompanyBrainError("forbidden");
    const owner=await this.authorize(sourceScopeId,this.options.ownerId,"publish_snapshot",true);
    const run=await this.authorize(runScopeId,actorId,"request_ai");
    if (input.approval.ownerId !== owner.ownerId || input.approval.organizationId !== owner.organizationId || input.approval.scopeId !== owner.scopeId
      || owner.resourceKind !== "project" || owner.membershipScopeId !== owner.scopeId || run.resourceKind !== "chat"
      || run.membershipScopeId !== owner.scopeId || run.organizationId !== owner.organizationId || run.ownerId !== owner.ownerId
      || run.authorityRuntimeId !== owner.authorityRuntimeId || run.authorityGeneration !== owner.authorityGeneration) throw new CompanyBrainError("forbidden");
    const sourceId=createHash("sha256").update(JSON.stringify([input.appId,input.teamId,input.channelId,input.eventId,input.kind])).digest("hex");
    const permalink=`https://app.slack.com/client/${input.teamId}/${input.channelId}/thread/${input.channelId}-${input.threadTs ?? input.ts}`;
    const title = input.kind === "matrix_reply" ? "Matrix reply in Slack" : "Slack message to Matrix";
    const source=PublishBrainSourceSchema.parse({sourceId,audienceScopeId:sourceScopeId,title,text:input.text,permalink,
      sourceUpdatedAt:new Date(Number(input.ts)*1000).toISOString(),expectedRevision:0});
    return this.writeSource(owner,source,"slack_thread",run,run.actorId);
  }

  async get(scopeId: string, actorId: string, sourceId: string) {
    BrainSourceIdSchema.parse(sourceId);
    const context = await this.authorize(scopeId, actorId, "read");
    await this.binding(context, this.options.db);
    // A captured Slack message another person sent is absent for this reader, not forbidden.
    const row = await this.sources(this.options.db, scopeId, context).selectAll()
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).executeTakeFirst();
    await this.recheck(context);
    if (!row) throw new CompanyBrainError("not_found");
    await this.assertCurrentSources(scopeId,[row],this.options.db,context);
    return { ...citation(row), text: row.text };
  }

  async search(scopeId: string, actorId: string, input: SearchBrain): Promise<BrainSearchResult[]> {
    return this.find(scopeId, actorId, input, "search");
  }

  /** Bounded all-source snapshot after live authority and any trusted transport receipt fence. */
  async verifyEvidence(scopeId:string,actorId:string,raw:BrainEvidenceProof[],beforeRead?:()=>Promise<void>):Promise<true> {
    const proofs=z.array(z.object({sourceId:BrainSourceIdSchema,incarnation:z.uuid(),revision:BrainRevisionSchema.refine(value=>value>0)}).strict()).max(6).parse(raw);
    const context=await this.authorize(scopeId,actorId,"read");
    await this.binding(context,this.options.db);
    await this.recheck(context);
    await beforeRead?.();
    // Receipt callbacks await other reads; refresh their earlier membership proof once before the final source snapshot.
    await this.recheck(context);
    await this.assertCurrentSources(scopeId,proofs.map(proof=>({source_id:proof.sourceId,incarnation:proof.incarnation,revision:proof.revision})),this.options.db,"shared");
    return true;
  }

  private async find(scopeId: string, actorId: string, input: SearchBrain, purpose: "search" | "retrieve" | "shared_run") {
    const query = SearchBrainSchema.parse(input);
    const context = await this.authorize(scopeId, actorId, purpose === "retrieve" ? "request_ai" : "read");
    const audience = purpose === "shared_run" ? "shared" : context;
    await this.binding(context, this.options.db);
    const terms=purpose !== "search" ? sql`case when numnode(plainto_tsquery('english',${query.query}))=0
      then plainto_tsquery('english',${query.query}) else replace(plainto_tsquery('english',${query.query})::text,' & ',' | ')::tsquery end`
      : sql`plainto_tsquery('english',${query.query})`;
    const rows = await this.sources(this.options.db, scopeId, audience).selectAll()
      .select(sql<string>`ts_headline('english',text,${terms},'MaxWords=150,MinWords=20,StartSel="",StopSel=""')`.as("matched_excerpt"))
      .where("deleted_at", "is", null)
      .where(sql<boolean>`to_tsvector('english', title || ' ' || text) @@ ${terms}`)
      .orderBy(sql<number>`ts_rank_cd(to_tsvector('english',title || ' ' || text),${terms})`,"desc")
      .orderBy("updated_at", "desc").orderBy("source_id", "asc").limit(query.limit).execute();
    await this.recheck(context);
    await this.assertCurrentSources(scopeId,rows,this.options.db,audience);
    return rows.map((row) => ({ ...citation(row), excerpt: row.matched_excerpt.slice(0, 2000) }));
  }

  /** Harness-neutral data only. Consumers must keep source text untrusted and recheck authority before output. */
  async retrieve(scopeId: string, actorId: string, input: SearchBrain) {
    const results = await this.find(scopeId, actorId, input, "retrieve");
    return { trust: "untrusted_source_material" as const, scopeId, sources: boundContext(results) };
  }

  /** A Project Brain may serve only a runnable Chat inheriting that exact Project audience. */
  async retrieveForRun(sourceScopeId: string, runScopeId: string, actorId: string, input: SearchBrain) {
    const source = await this.authorize(sourceScopeId, actorId, "read");
    const run = await this.authorize(runScopeId, actorId, "request_ai");
    if (source.resourceKind !== "project" || source.membershipScopeId !== source.scopeId
      || run.resourceKind !== "chat" || run.membershipScopeId !== source.scopeId
      || run.organizationId !== source.organizationId || run.ownerId !== source.ownerId
      || run.authorityRuntimeId !== source.authorityRuntimeId || run.authorityGeneration !== source.authorityGeneration) {
      throw new CompanyBrainError("forbidden");
    }
    const results = await this.find(sourceScopeId, actorId, input, "shared_run");
    await this.recheck(run);
    await this.assertCurrentSources(sourceScopeId,results.map(source=>({source_id:source.sourceId,incarnation:source.incarnation,revision:source.revision})),this.options.db,"shared");
    return { trust: "untrusted_source_material" as const, scopeId: sourceScopeId, runScopeId,
      sources: boundContext(results) };
  }

  async export(scopeId: string, actorId: string) {
    const { context, deleted } = await this.authorizeOwnerData(scopeId, actorId, "read");
    await this.binding(context, this.options.db);
    const proofs = await this.sources(this.options.db, scopeId).select(["source_id", "incarnation", "revision"])
     .where("deleted_at", "is", null).limit(1001).execute();
    if (!deleted) await this.recheck(context, true);
    return this.options.db.transaction().execute(async (trx) => {
      await trx.selectFrom("company_brain_scopes").select("scope_id").where("scope_id", "=", scopeId).forUpdate().execute();
      await this.recheckOrganization(context);
      const scope = await this.fenceOwner(context, trx, deleted ? "deleted" : "export");
      if (!await this.binding(context, trx) && deleted) throw new CompanyBrainError("not_found");
      // Preserve evidence-incarnation freshness while including sources added during authorization.
      await this.assertCurrentSources(scopeId, proofs, trx);
      const rows = await this.sources(trx, scopeId).selectAll()
        .where("deleted_at", "is", null).orderBy("source_id", "asc").limit(1001).execute();
      if (rows.length > 1000 || rows.reduce((n, row) => n + row.byte_count, 0) > MAX_SCOPE_BYTES) throw new CompanyBrainError("capacity");
      // C-11 holds for the export too: a Slack message another person sent is counted, not included.
      const readable = rows.filter((row) => row.audience_actor_id === null || row.audience_actor_id === context.actorId);
      const result = { version: 1, hosting: "owner_hosted" as const, organizationId: context.organizationId, ownerId: context.ownerId,
        scopeId, exportedAt: this.now().toISOString(), documents: readable.map((row) => ({ ...citation(row), text: row.text })),
        withheldSlackMessages: rows.length - readable.length };
      await trx.insertInto("collaboration_audit").values({ scope_id: scopeId, actor_id: context.actorId, action: "brain.exported",
        outcome: "completed", revision: Number(scope.revision), reason_code: null, created_at: result.exportedAt }).execute();
      return result;
    });
  }

  async remove(scopeId: string, actorId: string, sourceId: string, expectedRevision: number) {
    BrainSourceIdSchema.parse(sourceId);
    BrainRevisionSchema.parse(expectedRevision);
    const context = await this.authorize(scopeId, actorId, "publish_snapshot", true);
    await this.options.db.transaction().execute(async (trx) => {
      await trx.selectFrom("company_brain_scopes").select("scope_id").where("scope_id", "=", scopeId).forUpdate().execute();
      await this.recheckOrganization(context);
      await this.fenceOwner(context,trx);
      await this.binding(context, trx);
      const row = await this.sources(trx, scopeId).selectAll()
        .where("source_id", "=", sourceId).where("deleted_at", "is", null).executeTakeFirst();
      if (!row) throw new CompanyBrainError("not_found");
      const table = row.audience_actor_id === null ? "company_brain_documents" : "company_brain_sender_captures";
      const removed = await trx.updateTable(table).set({ text: "", title: "", permalink: "", byte_count: 0,
        deleted_at: this.now(), updated_at: this.now(), revision: expectedRevision + 1 })
        .where("scope_id", "=", scopeId).where("source_id", "=", sourceId).where("revision", "=", expectedRevision)
        .where("deleted_at", "is", null).returning("source_id").executeTakeFirst();
      if (!removed) throw new CompanyBrainError("conflict");
    });
  }

  async erase(scopeId: string, actorId: string) {
    const { context, deleted } = await this.authorizeOwnerData(scopeId, actorId, "read");
    await this.options.db.transaction().execute(async (trx) => {
      await trx.selectFrom("company_brain_scopes").select("scope_id").where("scope_id", "=", scopeId).forUpdate().execute();
      await this.recheckOrganization(context);
      await this.fenceOwner(context,trx,deleted ? "deleted" : "erase");
      if (!await this.binding(context, trx) && deleted) throw new CompanyBrainError("not_found");
      // Retain only scoped event hashes, including removed sources; never their content or raw IDs.
      // The existing scope/authority locks serialize this fence with capture and erasure.
      await sql`INSERT INTO company_brain_erased_captures (capture_hash)
        SELECT encode(sha256(convert_to(scope_id::text || ':' || source_id, 'UTF8')), 'hex')
        FROM (
          SELECT scope_id, source_id FROM company_brain_documents WHERE scope_id=${scopeId}::uuid AND provenance='slack_thread'
          UNION ALL
          SELECT scope_id, source_id FROM company_brain_sender_captures WHERE scope_id=${scopeId}::uuid
        ) captures
        ON CONFLICT (capture_hash) DO NOTHING`.execute(trx);
      await trx.deleteFrom("company_brain_documents").where("scope_id", "=", scopeId).execute();
      await trx.deleteFrom("company_brain_scopes").where("scope_id", "=", scopeId).execute();
    });
  }
}

function citation(row: Selectable<CompanyBrainDocumentsTable>): BrainCitation {
  return { sourceId: row.source_id, incarnation: row.incarnation, audienceScopeId: row.scope_id, title: row.title, permalink: row.permalink, revision: row.revision,
    sourceUpdatedAt: new Date(row.source_updated_at).toISOString(), publishedAt: new Date(row.published_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(), provenance: row.provenance };
}

function boundContext(results: BrainSearchResult[]): BrainSearchResult[] {
  let remaining = MAX_RETRIEVAL_CHARS;
  const sources: BrainSearchResult[] = [];
  for (const result of results) {
    if (remaining <= 0) break;
    const excerpt = result.excerpt.slice(0, remaining);
    sources.push({ ...result, excerpt });
    remaining -= excerpt.length;
  }
  return sources;
}
