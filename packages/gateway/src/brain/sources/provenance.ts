import { createHash } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import { z } from "zod/v4";
import { copySchema, originKey, originSchema } from "../../google-data/provenance/contracts.js";
import { createGoogleProvenanceStore } from "../../google-data/provenance/index.js";
import { googleContextOriginId } from "../../google-data/runtime/contexts.js";
import type { GoogleLocalPurgeCommand } from "../../google-data/purge-delivery/poller.js";
import type { GooglePilotPurgeReceipt } from "../../startup/google-pilot-copy-lifecycle.js";
import type { BrainDatabase, BrainSourcesTable } from "../database.js";
import { BrainError } from "../errors.js";
import { BRAIN_GOOGLE_PURPOSE, type BrainGoogleConnection } from "./google.js";

const Binding = z.strictObject({ origin: originSchema, retention: copySchema.shape.retention });
export type BrainGoogleBinding = z.infer<typeof Binding>;
export type BrainCopyKind = "item" | "entity" | "note" | "app";

export const brainCopyRef = (kind: BrainCopyKind, id: string) => `brain-${kind}-${id}`;
export const brainCopyHash = (value: string) => createHash("sha256").update(value).digest("hex");

export function googleBinding(ownerId: string, connection: BrainGoogleConnection): BrainGoogleBinding | null {
  const binding = Binding.safeParse({ origin: connection.origin, retention: connection.retention });
  if (!binding.success || !connection.consentId || !z.uuid().safeParse(connection.consentId).success
    || binding.data.origin.connectionId !== googleContextOriginId(ownerId, connection.connectionId, connection.consentId)
    || binding.data.origin.purpose !== BRAIN_GOOGLE_PURPOSE) return null;
  return binding.data;
}

/** All domain writes use the registry inside their transaction, before their copy is visible. */
export async function registerBrainCopy(
  tx: Kysely<BrainDatabase>, ownerId: string, kind: BrainCopyKind, id: string, contentHash: string,
  inSources: readonly BrainGoogleBinding[],
): Promise<void> {
  const entityRef = brainCopyRef(kind, id);
  const store = createGoogleProvenanceStore(tx);
  const current = await store.inspect(ownerId, "derived", entityRef);
  if (!inSources.length) throw new BrainError("unavailable");
  const retention = inSources.reduce((earliest, binding) =>
    binding.retention.deadline < earliest.deadline ? binding.retention : earliest, inSources[0]!.retention);
  const origins = [...new Map(inSources.map(({ origin }) => [originKey(origin), origin])).values()];
  await store.record({
    ownerId, kind: "derived", entityRef, contentHash, origins, retention,
    ...(current ? { baseRevision: current.revision } : {}),
  });
}

export async function requireBrainSource(tx: Kysely<BrainDatabase>, ownerId: string, sourceId: string): Promise<void> {
  const source = await tx.selectFrom("brain_sources").select("status")
    .where("id", "=", sourceId).where("scope_kind", "=", "personal").where("scope_id", "=", ownerId)
    .forShare().executeTakeFirst();
  if (!source || source.status.startsWith("forget")) throw new BrainError("unavailable");
}

const ParentBinding = z.object({
  entity_ref: z.string().max(160), origins: z.array(originSchema).min(1).max(32),
  retention_deadline: z.date(), retention_decision_id: z.string().max(160),
});

/** Tracks the exact copies that supplied the data even if the source's grant has since changed. */
export async function brainParentBindings(
  db: Kysely<BrainDatabase>, ownerId: string, kind: BrainCopyKind, ids: readonly string[],
): Promise<Map<string, BrainGoogleBinding[]>> {
  if (!ids.length || ids.length > 1_600) throw new BrainError("unavailable");
  const refs = [...new Set(ids.map((id) => brainCopyRef(kind, id)))];
  const result = await sql`SELECT entity_ref, origins, retention_deadline, retention_decision_id FROM google_copy_registry
    WHERE owner_id = ${ownerId} AND kind = 'derived' AND entity_ref = ANY(${refs}::text[])
      AND state = 'active' AND retention_deadline > now()`.execute(db);
  if (result.rows.length !== refs.length) throw new BrainError("unavailable");
  return new Map(ParentBinding.array().parse(result.rows).map((row) => [
    row.entity_ref.slice(`brain-${kind}-`.length),
    row.origins.map((origin) => ({
      origin, retention: { choice: "until", deadline: row.retention_deadline.toISOString(), decisionId: row.retention_decision_id },
    })),
  ]));
}

const COPY_BATCH = 500;

export function sourceGoogleOrigin(source: Pick<Selectable<BrainSourcesTable>, "scope_id" | "connection_id" | "google_origin_id" | "google_consent_id">) {
  return source.google_origin_id ?? (source.connection_id && source.google_consent_id
    ? googleContextOriginId(source.scope_id, source.connection_id, source.google_consent_id) : null);
}

export function sourcesForPurge(db: Kysely<BrainDatabase>, command: GoogleLocalPurgeCommand) {
  return db.selectFrom("brain_sources")
    .where("scope_kind", "=", "personal").where("scope_id", "=", command.ownerId)
    .where("connection_id", "=", command.googleAccountId)
    .where((eb) => eb.or([
      eb("google_origin_id", "=", command.originId),
      eb.and([eb("google_origin_id", "is", null), eb("google_consent_id", "=", command.consentId)]),
    ]));
}

/** Older writers recorded the account and purpose, never the consent that admitted each copy.
 * Settlement needs an authoritative historical binding. A current grant, profile revision or
 * opaque retention decision cannot establish that history. */
export function accountOnlyBrainCopies(ownerId: string, accountId: string, provenOrigin?: string | null) {
  const legacyOrigin = [{ connectionId: accountId, purpose: BRAIN_GOOGLE_PURPOSE }];
  const withoutProof = provenOrigin
    ? sql`AND NOT origins @> ${JSON.stringify([{ connectionId: provenOrigin, purpose: BRAIN_GOOGLE_PURPOSE }])}::jsonb`
    : sql``;
  return sql`SELECT entity_ref FROM google_copy_registry
    WHERE owner_id = ${ownerId} AND kind = 'derived' AND entity_ref LIKE 'brain-%' AND state <> 'deleted'
      AND origins @> ${JSON.stringify(legacyOrigin)}::jsonb ${withoutProof}`;
}

/** Correlated with the caller's brain_sources row (s). Earlier schemas may lack the optional tables. */
export function sourceHasRetainedData(tables = { entities: true, artifacts: true }) {
  return sql<boolean>`(s.item_count > 0 OR EXISTS (SELECT 1 FROM brain_items i WHERE i.source_id = s.id)
    OR ${tables.entities ? sql`EXISTS (SELECT 1 FROM brain_entities e
      WHERE e.owner_id = s.scope_id AND to_jsonb(e)->>'google_source_id' = s.id::text)` : sql`false`}
    OR ${tables.artifacts ? sql`EXISTS (SELECT 1 FROM brain_source_artifacts a WHERE a.source_id = s.id)` : sql`false`})`;
}

/** Also works while Brain's migration is unavailable and when the owner never installed Brain. */
export async function assertBrainPurgeSettled<DB>(db: Kysely<DB>, command: GoogleLocalPurgeCommand): Promise<void> {
  const { ownerId, googleAccountId, originId, consentId } = command;
  const receipts = await sql`SELECT 1 WHERE EXISTS (${accountOnlyBrainCopies(ownerId, googleAccountId)})
    OR EXISTS (SELECT 1 FROM google_copy_registry
      WHERE owner_id = ${ownerId} AND kind = 'derived' AND entity_ref LIKE 'brain-%' AND state <> 'deleted'
        AND origins @> ${JSON.stringify([{ connectionId: originId }])}::jsonb)`.execute(db);
  if (receipts.rows.length) throw new BrainError("unavailable");
  const tables = await sql<{ sources: boolean; entities: boolean; artifacts: boolean }>`SELECT
    to_regclass('brain_sources') IS NOT NULL AS sources, to_regclass('brain_entities') IS NOT NULL AS entities,
    to_regclass('brain_source_artifacts') IS NOT NULL AS artifacts`.execute(db);
  const installed = tables.rows[0]!;
  if (!installed.sources) return;
  // The consent columns arrived after source rows and extracted data. Check old shapes without
  // guessing which migrations committed before startup failed.
  const sources = await sql`SELECT 1 FROM brain_sources s
    WHERE s.scope_kind = 'personal' AND s.scope_id = ${ownerId} AND s.connection_id = ${googleAccountId}
      AND (s.kind IN ('gmail','calendar') OR to_jsonb(s)->>'retired_kind' IN ('gmail','calendar'))
      AND (to_jsonb(s)->>'google_origin_id' = ${originId} OR (to_jsonb(s)->>'google_origin_id' IS NULL
        AND (to_jsonb(s)->>'google_consent_id' IS NULL OR to_jsonb(s)->>'google_consent_id' = ${consentId})))
      AND ${sourceHasRetainedData(installed)}
    LIMIT 1`.execute(db);
  if (sources.rows.length) throw new BrainError("unavailable");
}

/** Existing Google cleanup keeps running even before the Brain module is available. */
export async function completeGooglePurgeWithBrain<DB>(
  db: Kysely<DB>, command: GoogleLocalPurgeCommand, purgeExisting: () => Promise<GooglePilotPurgeReceipt>,
  purgeBrain: ((command: GoogleLocalPurgeCommand, signal: AbortSignal) => Promise<readonly string[]>) | undefined,
  signal: AbortSignal,
): Promise<GooglePilotPurgeReceipt> {
  const receipt = await purgeExisting();
  try {
    const requestIds = await purgeBrain?.(command, signal);
    if (requestIds) {
      const current = requestIds.length && !receipt.complete ? await purgeExisting() : receipt;
      return { ...current, requestIds: [...new Set([...current.requestIds, ...requestIds])] };
    }
  } catch (error: unknown) {
    console.warn("[brain] Google purge callback unavailable:", error instanceof Error ? error.name : typeof error);
  }
  signal.throwIfAborted();
  await assertBrainPurgeSettled(db, command);
  return receipt;
}

/** The domain purge runs first. Retire only Brain copies from the existing Google-data queue. */
export async function finishBrainCopyPurge(db: Kysely<BrainDatabase>, ownerId: string, originId: string, signal: AbortSignal) {
  const copies = await sql`SELECT 1 FROM google_copy_registry
    WHERE owner_id = ${ownerId} AND kind = 'derived' AND entity_ref LIKE 'brain-%'
      AND origins @> ${JSON.stringify([{ connectionId: originId }])}::jsonb LIMIT 1`.execute(db);
  if (!copies.rows.length) return null;
  const store = createGoogleProvenanceStore(db);
  const request = await store.requestPurge(ownerId, originId, `brain-origin-${originId}`);
  // Old shared expiry workers had no Brain handler. The domain erase has already run here.
  await sql`UPDATE google_copy_purge_jobs j SET state = 'pending', reason = NULL, attempts = 0,
    next_attempt = now(), revision = j.revision + 1, updated_at = now()
    FROM google_copy_registry c WHERE j.copy_id = c.id AND j.owner_id = c.owner_id AND c.owner_id = ${ownerId}
      AND c.kind = 'derived' AND c.entity_ref ~ '^brain-(item|entity|note|app)-[0-9a-f-]{36}$'
      AND c.origins @> ${JSON.stringify([{ connectionId: originId }])}::jsonb AND c.state = 'purging'
      AND j.state = 'unresolved' AND j.reason = 'unavailable'`.execute(db);
  for (;;) {
    signal.throwIfAborted();
    const rows = await sql<{ id: string }>`SELECT id FROM google_copy_registry
      WHERE owner_id = ${ownerId} AND kind = 'derived' AND entity_ref LIKE 'brain-%'
        AND origins @> ${JSON.stringify([{ connectionId: originId }])}::jsonb AND state = 'purging'
      LIMIT ${COPY_BATCH}`.execute(db);
    if (!rows.rows.length) return request.id;
    const ids = rows.rows.map(({ id }) => id);
    for (let i = 0; i < ids.length; i++) {
      signal.throwIfAborted();
      const claim = await store.claimPurge("brain-source-forget", { ownerId, copyIds: ids });
      if (!claim) throw new BrainError("unavailable");
      const outcome = await store.executeClaim(claim, { derived: async ({ entityRef, expectedHash, ownerId: owner }) => {
        if (owner !== ownerId) return { status: "unavailable" };
        const target = /^brain-(item|entity|note|app)-([0-9a-f-]{36})$/.exec(entityRef);
        if (!target || !z.uuid().safeParse(target[2]).success) return { status: "unavailable" };
        if (target[1] === "item") {
          // A move or Trash can leave a soft-deleted search copy at the former path.
          const item = await db.selectFrom("brain_items").select("content_hash").where("id", "=", target[2]!)
            .where("scope_id", "=", ownerId).where("kind", "=", "note").where("google_origin", "=", true)
            .where("deleted_at", "is not", null).executeTakeFirst();
          if (item && brainCopyHash(item.content_hash) === expectedHash) {
            const removed = await db.deleteFrom("brain_items").where("id", "=", target[2]!)
              .where("scope_id", "=", ownerId).where("content_hash", "=", item.content_hash)
              .where("deleted_at", "is not", null).returning("id").executeTakeFirst();
            if (removed) return { status: "deleted" };
          }
        }
        const table = target[1] === "item" ? "brain_items" : target[1] === "entity" ? "brain_entities" : "brain_source_artifacts";
        const exists = await db.selectFrom(table).select("id").where("id", "=", target[2]!).executeTakeFirst();
        return { status: exists ? "modified" : "missing" };
      } });
      if (outcome !== "deleted") throw new BrainError("unavailable");
    }
  }
}
