import { sql, type Kysely, type Selectable } from "kysely";
import { z } from "zod/v4";
import { BrainSourceScopesSchema, type BrainSourceErrorSchema } from "@matrix-os/contracts/brain";
import type { BrainDatabase, BrainSourcesTable } from "../database.js";
import { BrainEntityRepository } from "../entities/repository.js";
import { runBrainExtraction } from "../extract/runner.js";
import { SNIPPET_MAX_CHARS, type SourceDoc } from "../extract/types.js";
import { calendarStep } from "./calendar-source.js";
import { frequentContactStep, gmailCursors, gmailStep, GmailContactScanSchema, GmailContactsSchema, GmailCursorSchema } from "./gmail-source.js";
import { googleCall, type BrainGoogleConnection, type BrainGoogleSourcesPort, BRAIN_GOOGLE_PURPOSE } from "./google.js";
import { brainCopyHash, googleBinding, registerBrainCopy, type BrainGoogleBinding } from "./provenance.js";
import { leaseUntil, releaseSourceJob, retrySourceJob, SOURCE_PHASE_MS, SOURCE_WATCHDOG_MS, type SourceJob } from "./job-leases.js";

export const SOURCE_MAX_ITEMS = 3_000;
const EXTRACT_EVERY = 25;
const DAY = 86_400_000;
const YEAR = 365 * DAY;
const Checkpoint = z.object({
  gmail: GmailCursorSchema.optional(),
  gmailQueue: z.array(GmailCursorSchema).max(3).optional(),
  contactScan: GmailContactScanSchema.optional(),
  contacts: GmailContactsSchema.optional(),
  calendar: z.string().max(1024).optional(),
  historyId: z.string().regex(/^\d{1,20}$/).optional(),
  pending: z.number().int().nonnegative().max(100).default(0),
  limited: z.boolean().optional(),
});
type Checkpoint = z.infer<typeof Checkpoint>;
type SourceRow = Selectable<BrainSourcesTable>;
type Status = "running" | "complete" | "slow" | "partial" | "failed" | "not_connected";
type Code = z.infer<typeof BrainSourceErrorSchema> | null;

interface Worker {
  db: Kysely<BrainDatabase>;
  google: BrainGoogleSourcesPort;
  source: SourceRow;
  now(): Date;
  signal: AbortSignal;
  publish(): Promise<void>;
}

function sourceDoc(row: { id: string; source_doc: unknown }): SourceDoc {
  return { ...(row.source_doc as SourceDoc), itemId: row.id };
}

async function writeItems(
  db: Kysely<BrainDatabase>, source: SourceRow, docs: readonly SourceDoc[], binding: BrainGoogleBinding, signal: AbortSignal,
) {
  if (!docs.length) return;
  const written = await db.insertInto("brain_items").values([...new Map(docs.map((doc) => [doc.itemId, doc])).values()].map((doc) => {
    const body = doc.snippet.slice(0, SNIPPET_MAX_CHARS);
    const value = JSON.stringify({ ...doc, snippet: body });
    return {
      source_id: source.id, scope_id: source.scope_id, external_id: doc.itemId,
      kind: doc.kind, title: doc.subject, body, occurred_at: doc.date, google_origin: true, source_doc: value,
      content_hash: brainCopyHash(value),
    };
  })).onConflict((conflict) => conflict.columns(["source_id", "external_id"]).doUpdateSet({
    kind: sql`excluded.kind`, title: sql`excluded.title`, body: sql`excluded.body`, occurred_at: sql`excluded.occurred_at`,
    google_origin: true, source_doc: sql`excluded.source_doc`, content_hash: sql`excluded.content_hash`, deleted_at: null, updated_at: sql`now()`,
  }).where(sql<boolean>`brain_items.content_hash IS DISTINCT FROM excluded.content_hash OR brain_items.deleted_at IS NOT NULL`))
    .returning(["id", "content_hash"]).execute();
  for (const { id, content_hash } of written) {
    signal.throwIfAborted();
    await registerBrainCopy(db, source.scope_id, "item", id, content_hash, [binding]);
  }
}

/** The lease revision is bumped in the same commit as the items, discoveries and resume cursor. */
async function commit(worker: Worker, job: SourceJob, checkpoint: Checkpoint, docs: SourceDoc[], connection: BrainGoogleConnection | null,
  status: Status, error: Code = null, keepExistingBody = false): Promise<SourceJob | undefined> {
  const { db, now, source, signal } = worker;
  const saved = await db.transaction().execute(async (trx) => {
    const at = now();
    const settings = await trx.selectFrom("brain_settings").select("paused_at").where("owner_id", "=", source.scope_id).executeTakeFirst();
    if (signal.aborted || settings?.paused_at) return undefined;
    const current = await trx.selectFrom("brain_sources").select(["status", "revision", "item_count", "google_origin_id"]).where("id", "=", source.id).forUpdate().executeTakeFirst();
    if (current?.revision !== source.revision || !["queued", "running"].includes(current.status)) return undefined;
    const held = await trx.updateTable("brain_source_jobs").set({
      revision: sql`revision + 1`, progressed_at: at, lease_until: status === "running" ? leaseUntil(at) : null,
      retry_at: null, timeout_attempts: 0,
    }).where("source_id", "=", source.id).where("revision", "=", job.revision).where("lease_until", ">", at).returningAll().executeTakeFirst();
    if (!held) return undefined;
    const binding = connection && googleBinding(source.scope_id, connection);
    if (docs.length && !binding) throw new Error("Missing Google provenance");
    const originId = binding?.origin.connectionId;
    if (originId && current.google_origin_id && current.google_origin_id !== originId) throw new Error("Google consent origin changed");
    const existing = docs.length ? await trx.selectFrom("brain_items").select(["external_id", "body"])
      .where("source_id", "=", source.id).where("deleted_at", "is", null)
      .where("external_id", "in", docs.map(({ itemId }) => itemId)).execute() : [];
    const byId = new Map(existing.map((row) => [row.external_id, row]));
    let remaining = Math.max(0, SOURCE_MAX_ITEMS - current.item_count);
    const newBodies = docs.filter((doc) => doc.kind === "email" && doc.snippet && !byId.has(doc.itemId)).length;
    if (newBodies > remaining) {
      // Prioritize newly consented body matches over older header-only copies. Keep entity evidence.
      const evicted = await sql<{ id: string }>`DELETE FROM brain_items WHERE id IN (
        SELECT i.id FROM brain_items i WHERE i.source_id=${source.id} AND i.kind='email' AND i.body='' AND i.deleted_at IS NULL
          AND NOT (i.external_id=ANY(${docs.map(({ itemId }) => itemId)}::text[]))
          AND NOT EXISTS (SELECT 1 FROM brain_entities e CROSS JOIN LATERAL jsonb_array_elements(e.evidence) evidence
            WHERE e.owner_id=${source.scope_id} AND e.deleted_at IS NULL AND evidence->>'itemId'=i.id::text)
        ORDER BY i.occurred_at,i.id LIMIT ${newBodies - remaining}
      ) RETURNING id`.execute(trx);
      remaining += evicted.rows.length;
      if (evicted.rows.length) checkpoint.limited = true;
    }
    const admitted = docs.flatMap((doc) => {
      const currentItem = byId.get(doc.itemId);
      if (currentItem) return keepExistingBody && currentItem.body ? [] : [doc];
      if (remaining > 0) { remaining--; return [doc]; }
      checkpoint.limited = true;
      return [];
    });
    if (binding) await writeItems(trx, source, admitted, binding, signal);
    const itemCount = Number((await trx.selectFrom("brain_items").select((eb) => eb.fn.countAll().as("count"))
      .where("source_id", "=", source.id).where("deleted_at", "is", null).executeTakeFirstOrThrow()).count);
    if (itemCount >= SOURCE_MAX_ITEMS && checkpoint.gmailQueue?.some(({ mode }) => mode === "headers" || mode === "history")) {
      // Metadata cannot add a row at capacity. Body phases can still enrich existing items.
      checkpoint.gmailQueue = checkpoint.gmailQueue.filter(({ mode }) => mode !== "headers" && mode !== "history");
      checkpoint.limited = true;
    }
    const finalStatus = (checkpoint.limited && (status === "complete" || (status === "running" && checkpoint.gmailQueue?.length === 0)))
      || (source.kind === "calendar" && status === "running" && itemCount >= SOURCE_MAX_ITEMS) ? "partial" : status;
    let discovered = held.discovered;
    checkpoint.pending += admitted.length;
    if (finalStatus === "partial" || (connection && (finalStatus === "complete" || finalStatus === "slow" || checkpoint.pending >= EXTRACT_EVERY))) {
      const rows = await trx.selectFrom("brain_items").select(["id", "source_doc"])
        .where("source_id", "=", source.id).where("deleted_at", "is", null).where("source_doc", "is not", null)
        .orderBy("occurred_at", "desc").limit(SOURCE_MAX_ITEMS).execute();
      const counts = await runBrainExtraction(new BrainEntityRepository(trx, null), source.scope_id, rows.map(sourceDoc), {
        ownAddresses: connection?.ownAddresses, googleSourceId: source.id, signal,
      });
      discovered = counts.person + counts.subscription + counts.important_date + counts.recurring;
      checkpoint.pending = 0;
    }
    if (finalStatus !== "running") {
      delete checkpoint.contactScan;
      delete checkpoint.contacts;
    }
    await trx.updateTable("brain_source_jobs").set({
      checkpoint: JSON.stringify(checkpoint), discovered, ...(finalStatus !== "running" ? { lease_until: null } : {}),
    }).where("source_id", "=", source.id).where("revision", "=", held.revision).execute();
    await trx.updateTable("brain_sources").set({
      status: finalStatus, error_code: error, item_count: itemCount,
      ...(originId ? { google_origin_id: originId, google_consent_id: connection?.consentId } : {}),
      ...(finalStatus === "complete" ? { last_sync_at: at, cursor: checkpoint.historyId ?? source.cursor } : {}),
    }).where("id", "=", source.id).where("revision", "=", source.revision).execute();
    const paused = (await trx.selectFrom("brain_settings").select("paused_at").where("owner_id", "=", source.scope_id).executeTakeFirst())?.paused_at;
    if (paused) throw new DOMException("Source paused", "AbortError");
    signal.throwIfAborted();
    const changed = current.status !== finalStatus || current.item_count !== itemCount || job.discovered !== discovered;
    return { job: { ...held, lease_until: finalStatus === "running" ? held.lease_until : null, discovered }, changed };
  });
  if (saved?.changed) await worker.publish();
  return saved?.job;
}

export async function runSource(worker: Worker, initial: SourceJob): Promise<void> {
  const { source, google, now, signal, db } = worker;
  const scopes = BrainSourceScopesSchema.parse(source.consent);
  const started = initial.started_at.getTime();
  const since = started - YEAR;
  let job = initial;
  let checkpoint = Checkpoint.parse(job.checkpoint);
  let connection: BrainGoogleConnection | null = null;
  let status: Status = "running";
  let error: Code = null;
  try {
    const resolve = () => googleCall(signal, (callSignal) => google.resolve({ ownerId: source.scope_id, kind: scopes.kind, purpose: BRAIN_GOOGLE_PURPOSE }, callSignal));
    // The phase deadline persists across pauses, restarts and lease takeovers.
    if (now().getTime() >= started + SOURCE_PHASE_MS) {
      status = "partial";
      return;
    }
    connection = await resolve();
    if (!connection?.accessGranted || connection.connectionId !== source.connection_id || !googleBinding(source.scope_id, connection)) {
      connection = null;
      status = "not_connected";
      return;
    }
    const phaseSignal = AbortSignal.timeout(Math.max(1, started + SOURCE_PHASE_MS - now().getTime()));
    const read = (request: Parameters<BrainGoogleConnection["read"]>[0], callSignal: AbortSignal) => connection!.read(request, callSignal);
    if (scopes.kind === "gmail" && !checkpoint.gmailQueue) {
      const initial = gmailCursors(scopes, source.cursor);
      const resume = checkpoint.gmail;
      checkpoint.gmailQueue = resume && resume.mode !== "frequent"
        ? [resume, ...initial.filter(({ mode }) => mode !== resume.mode && !(resume.mode === "headers" && mode === "history"))] : initial;
      delete checkpoint.gmail;
    }
    if (!checkpoint.contacts && checkpoint.gmailQueue?.some(({ mode }) => mode === "frequent")) {
      checkpoint.gmailQueue = checkpoint.gmailQueue.map((cursor) => cursor.mode === "frequent" ? { mode: "sent_contacts" } : cursor);
    }

    while (!signal.aborted) {
      if (phaseSignal.aborted || now().getTime() >= started + SOURCE_PHASE_MS) { status = "partial"; break; }
      const remaining = SOURCE_WATCHDOG_MS - (now().getTime() - job.progressed_at.getTime());
      if (remaining <= 0) { status = "slow"; break; }
      const stepSignal = AbortSignal.any([signal, phaseSignal, AbortSignal.timeout(remaining)]);
      let docs: SourceDoc[];
      let done: boolean;
      let keepExistingBody = false;
      if (scopes.kind === "gmail") {
        const [cursor, ...pending] = checkpoint.gmailQueue ?? [];
        if (!cursor) { status = checkpoint.limited ? "partial" : "complete"; break; }
        if (cursor.mode === "sent_contacts") {
          const contactStep = await frequentContactStep(read, stepSignal, since, connection.ownAddresses, cursor,
            checkpoint.contactScan ?? { pages: 0, counts: [], seen: [] });
          if (contactStep.cursor) {
            checkpoint.contactScan = contactStep.scan;
            pending.push(contactStep.cursor);
          } else {
            delete checkpoint.contactScan;
            checkpoint.contacts = contactStep.contacts ?? [];
            if (checkpoint.contacts.length) pending.push({ mode: "frequent", contactBatch: 0 });
          }
          docs = [];
        } else {
          const step = await gmailStep({ read, signal: stepSignal, since, cursor, contacts: checkpoint.contacts ?? [], syncHistoryId: source.cursor });
          if (step.cursor) pending.push(step.cursor);
          if (step.historyId && (!checkpoint.historyId || BigInt(step.historyId) > BigInt(checkpoint.historyId))) checkpoint.historyId = step.historyId;
          docs = step.docs;
        }
        checkpoint.gmailQueue = pending;
        done = pending.length === 0;
        keepExistingBody = (scopes.receiptBodies || scopes.frequentContactBodies) && cursor.mode === "headers";
      } else {
        const step = await calendarStep(read, stepSignal, since, started + 90 * DAY, checkpoint.calendar);
        done = !step.pageToken;
        checkpoint = { ...checkpoint, calendar: step.pageToken };
        docs = step.docs;
      }
      const expired = now().getTime() >= started + SOURCE_PHASE_MS;
      const next = await commit(worker, job, checkpoint, docs, connection, expired ? "partial" : done ? "complete" : "running", null, keepExistingBody);
      if (!next) return;
      job = next;
      if (!job.lease_until) return;
    }
  } catch (caught: unknown) {
    if (signal.aborted || (caught instanceof DOMException && caught.name === "AbortError")) return;
    const timedOut = caught instanceof DOMException && caught.name === "TimeoutError";
    status = now().getTime() >= started + SOURCE_PHASE_MS ? "partial"
      : now().getTime() - job.progressed_at.getTime() >= SOURCE_WATCHDOG_MS ? "slow" : "failed";
    if (timedOut && status === "failed" && await retrySourceJob(db, job, now())) {
      status = "running";
      job = { ...job, lease_until: null };
      return;
    }
    error = timedOut ? "timeout" : "unavailable";
    if (!timedOut) console.warn("[brain] source worker failed:", caught instanceof Error ? caught.name : typeof caught);
  } finally {
    try {
      if (!signal.aborted && status !== "running") await commit(worker, job, checkpoint, [], connection, status, error);
    } finally {
      if (job.lease_until) await releaseSourceJob(db, job);
    }
  }
}
