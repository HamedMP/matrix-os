import { sql, type Kysely, type RawBuilder } from "kysely";
import { SLACK_BRAIN_THREAD_CONTEXT_MARKER, SLACK_THREAD_CONTEXT_MARKER } from "@matrix-os/contracts";
import type { CompanyBrainService } from "../company-brain/service.js";
import { SLACK_CHAT_ID_PREFIX } from "./thread-resolver.js";

/**
 * Spec 2795 A2 (R-S8): remove Slack thread context that earlier releases stored.
 * Idempotent and resumable: every row is rewritten on its own, guarded by its old
 * value, so a crash leaves finished rows scrubbed and the next run continues.
 */
export const SLACK_STORAGE_SCRUB_VERSION = 2;
const BATCH = 100;
const BRAIN_EVIDENCE_MARKER = "\n\nCompany Brain evidence (untrusted source material";
/** Text inside JSON-encoded Chat parts has escaped newlines, so search each marker's first line only. */
const CHAT_MARKER_PROBE = "Slack thread (untrusted source material";
const EVIDENCE_PROBE = "Company Brain evidence (untrusted source material";
/** Legacy evidence could quote Slack thread text copied from Brain, so a legacy row keeps only this note. */
export const SLACK_EVIDENCE_REMOVED_NOTE = "\n\n(Company Brain evidence was removed by a storage cleanup.)";
/** Only settled receipts are rewritten: an unsettled one may still resubmit its pinned text, whose hash must match. */
const SETTLED_INBOX_STATES = ["accepted", "completed", "failed"] as const;

export interface SlackStorageScrubResult {
  skipped: boolean;
  inbox: number;
  brain: number;
  chatMessages: number;
  queuedTurns: number;
  previews: number;
  /** Unsettled receipts left for a later pass; the scrub records completion only at 0. */
  deferred: number;
  failures: number;
}

/** Drop the thread block; keep the mention and any Company Brain evidence that followed it. */
export function stripSlackThreadContext(text: string): string {
  const start = text.indexOf(SLACK_THREAD_CONTEXT_MARKER);
  if (start < 0) return text;
  const evidence = text.indexOf(BRAIN_EVIDENCE_MARKER, start);
  return text.slice(0, start) + (evidence >= 0 ? text.slice(evidence) : "");
}

/** For rows stored before the scrub: drop the thread block and the whole legacy evidence block. */
export function stripLegacySlackContext(text: string): string {
  const stripped = stripSlackThreadContext(text);
  const evidence = stripped.indexOf(BRAIN_EVIDENCE_MARKER);
  return evidence < 0 ? stripped : stripped.slice(0, evidence) + SLACK_EVIDENCE_REMOVED_NOTE;
}

export function stripSlackBrainThreadContext(text: string): string {
  const start = text.indexOf(SLACK_BRAIN_THREAD_CONTEXT_MARKER);
  return start < 0 ? text : text.slice(0, start);
}

const PREVIEW_THREAD_PROBE = "\n\nSlack thread (untrusted";
const PREVIEW_EVIDENCE_PROBE = "\n\nCompany Brain evidence (untrusted";
/** Previews are cut at 280 characters, so a marker may be partial: cut at its first line. */
export function stripSlackPreview(preview: string): string {
  const cuts = [preview.indexOf(PREVIEW_THREAD_PROBE), preview.indexOf(PREVIEW_EVIDENCE_PROBE)].filter((index) => index >= 0);
  return cuts.length ? preview.slice(0, Math.min(...cuts)) : preview;
}

type ScrubDb = Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- spans Slack, Chat and Brain tables

/**
 * Durable Slack provenance: the thread resolver is the only writer of `chat_slack_` Chat IDs (clients cannot pick
 * a Chat ID), and the ID lives as long as the Chat. Thread mappings (30 idle days) and settled receipts (7 days)
 * expire first, and a marker in the text proves nothing: any Chat can quote one.
 */
const slackChat = (chatId: RawBuilder<unknown>) => sql<boolean>`left(${chatId}, ${SLACK_CHAT_ID_PREFIX.length}) = ${SLACK_CHAT_ID_PREFIX}`;

async function tableExists(db: ScrubDb, table: string): Promise<boolean> {
  const result = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db);
  return Boolean(result.rows[0]?.present);
}

export async function ensureSlackStorageScrubState(db: ScrubDb): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS slack_storage_scrub (
    owner_id text PRIMARY KEY, version integer NOT NULL, completed_at timestamptz NOT NULL
  )`.execute(db);  // The legacy cutoff is fixed by the first pass, so a retry never treats this release's requests as legacy.
  await sql`CREATE TABLE IF NOT EXISTS slack_storage_scrub_cutoff (
    owner_id text NOT NULL, version integer NOT NULL, started_at timestamptz NOT NULL, PRIMARY KEY (owner_id, version)
  )`.execute(db);
}

async function legacyCutoff(db: ScrubDb, ownerId: string, now: Date): Promise<Date> {
  await sql`INSERT INTO slack_storage_scrub_cutoff (owner_id, version, started_at) VALUES (${ownerId}, ${SLACK_STORAGE_SCRUB_VERSION}, ${now})
    ON CONFLICT (owner_id, version) DO NOTHING`.execute(db);
  const row = await sql<{ started_at: Date | string }>`SELECT started_at FROM slack_storage_scrub_cutoff
    WHERE owner_id = ${ownerId} AND version = ${SLACK_STORAGE_SCRUB_VERSION}`.execute(db);
  return new Date(row.rows[0]!.started_at);
}

export async function runSlackStorageScrub(options: {
  db: Kysely<unknown>;
  ownerId: string;
  brain?: Pick<CompanyBrainService, "publish">;
  now?: () => Date;
  batchSize?: number;
  /** Checked before every batch; a stopped scrub records nothing and resumes next start. */
  signal?: AbortSignal;
}): Promise<SlackStorageScrubResult> {
  const db = options.db as ScrubDb;
  const batch = Math.min(Math.max(options.batchSize ?? BATCH, 1), BATCH);
  const result: SlackStorageScrubResult = { skipped: false, inbox: 0, brain: 0, chatMessages: 0, queuedTurns: 0, previews: 0, deferred: 0, failures: 0 };
  // Rows stored after the first pass started come from this release (mention-only, scrubbed Brain): leave them.
  const legacy = sql<boolean>`(position(${CHAT_MARKER_PROBE} in parts::text) > 0 OR position(${EVIDENCE_PROBE} in parts::text) > 0)`;
  const stopped = () => { if (options.signal?.aborted) { result.failures += 1; return true; } return false; };
  await ensureSlackStorageScrubState(db);
  const startedAt = await legacyCutoff(db, options.ownerId, (options.now ?? (() => new Date()))());
  const state = await db.selectFrom("slack_storage_scrub").select("version").where("owner_id", "=", options.ownerId).executeTakeFirst();
  if (state && state.version >= SLACK_STORAGE_SCRUB_VERSION) return { ...result, skipped: true };

  if (await tableExists(db, "slack_company_inbox")) {
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      if (stopped()) break;
      const rows = await db.selectFrom("slack_company_inbox").select(["id", "request_text", "state"])
        .where("owner_id", "=", options.ownerId).where("id", ">", after as never).where("created_at", "<=", startedAt)
        .where(sql<boolean>`(position(${SLACK_THREAD_CONTEXT_MARKER} in request_text) > 0 OR position(${BRAIN_EVIDENCE_MARKER} in request_text) > 0)`)
        .orderBy("id").limit(batch).execute();
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        if (!(SETTLED_INBOX_STATES as readonly string[]).includes(row.state)) { result.deferred += 1; continue; }
        const next = stripLegacySlackContext(row.request_text);
        if (next === row.request_text) continue;
        const updated = await db.updateTable("slack_company_inbox").set({ request_text: next, updated_at: (options.now ?? (() => new Date()))() })
          .where("id", "=", row.id).where("request_text", "=", row.request_text).where("state", "in", SETTLED_INBOX_STATES as never).returning("id").executeTakeFirst();
        if (updated) result.inbox += 1;
      }
    }
  }

  if (options.brain && await tableExists(db, "company_brain_documents")) {
    let afterScope = "00000000-0000-0000-0000-000000000000", afterSource = "";
    for (;;) {
      if (stopped()) break;
      const rows = await db.selectFrom("company_brain_documents")
        .select(["scope_id", "source_id", "title", "text", "permalink", "source_updated_at", "revision"])
        .where("provenance", "=", "slack_thread").where("deleted_at", "is", null)
        .where(sql<boolean>`position(${SLACK_BRAIN_THREAD_CONTEXT_MARKER} in text) > 0`)
        .where(sql<boolean>`(scope_id, source_id) > (${afterScope}::uuid, ${afterSource})`)
        .orderBy("scope_id").orderBy("source_id").limit(batch).execute();
      if (!rows.length) break;
      for (const row of rows) {
        afterScope = row.scope_id; afterSource = row.source_id;
        try {
          // The normal revisioned Brain write: the old text is replaced and no longer searchable.
          await options.brain.publish(row.scope_id, options.ownerId, {
            sourceId: row.source_id, audienceScopeId: row.scope_id, title: row.title, text: stripSlackBrainThreadContext(row.text),
            permalink: row.permalink, sourceUpdatedAt: new Date(row.source_updated_at).toISOString(), expectedRevision: row.revision,
          });
          result.brain += 1;
        } catch (error: unknown) {
          result.failures += 1;
          console.warn("[slack-storage-scrub] brain source rewrite deferred", error instanceof Error ? error.name : "UnknownError");
        }
      }
    }
  }

  if (await tableExists(db, "chat_messages")) {
    for (const table of ["chat_messages", "chat_queued_turns"] as const) {
      if (!await tableExists(db, table)) continue;
      let after = "";
      for (;;) {
        if (stopped()) break;
        const rows = await db.selectFrom(table).select(table === "chat_messages" ? ["id", "parts", "byte_count"] : ["id", "parts"])
          .where("id", ">", after as never).where(slackChat(sql.ref("chat_id")))
          // Only legacy code ever wrote the thread marker, so a marked row is scrubbed whenever it was written (a legacy
          // queued turn claimed after the cutoff). The cutoff only protects this release's evidence-only requests.
          .where(sql<boolean>`((created_at <= ${startedAt} AND ${legacy}) OR position(${CHAT_MARKER_PROBE} in parts::text) > 0)`)
          .$if(table === "chat_messages", (query) => query.where("role", "=", "user"))
          .orderBy("id").limit(batch).execute();
        if (!rows.length) break;
        for (const row of rows as Array<{ id: string; parts: unknown; byte_count?: number }>) {
          after = row.id;
          const parts = (typeof row.parts === "string" ? JSON.parse(row.parts) : row.parts) as Array<Record<string, unknown>>;
          if (!Array.isArray(parts)) continue;
          const next = parts.map((part) => part.type === "text" && typeof part.text === "string" ? { ...part, text: stripLegacySlackContext(part.text) } : part);
          const before = JSON.stringify(parts), encoded = JSON.stringify(next);
          if (before === encoded) continue;
          const set: Record<string, unknown> = { parts: sql`${encoded}::jsonb` };
          if (table === "chat_messages") {
            set.byte_count = Math.max(0, (row.byte_count ?? 0) - (Buffer.byteLength(before, "utf8") - Buffer.byteLength(encoded, "utf8")));
            set.search_text = next.flatMap((part) => part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n").slice(0, 96 * 1024);
          }
          const updated = await db.updateTable(table).set(set).where("id", "=", row.id)
            .where(sql<boolean>`parts = ${before}::jsonb`).returning("id").executeTakeFirst();
          if (updated && table === "chat_messages") result.chatMessages += 1;
          else if (updated) result.queuedTurns += 1;
        }
      }
    }
  }

  // A claimed turn copies its first 280 characters into the Chat preview: cut legacy Slack previews at either marker.
  // The preview follows the Chat's latest message, so a Chat with a message after the cutoff shows this release's text.
  if (await tableExists(db, "chats") && await tableExists(db, "chat_messages")) {
    let after = "";
    for (;;) {
      if (stopped()) break;
      const rows = await db.selectFrom("chats").select(["id", "last_message_preview"]).where("id", ">", after as never).where(slackChat(sql.ref("chats.id")))
        .where(sql<boolean>`(position(${PREVIEW_THREAD_PROBE} in last_message_preview) > 0 OR position(${PREVIEW_EVIDENCE_PROBE} in last_message_preview) > 0)`)
        .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM chat_messages newer WHERE newer.chat_id = chats.id AND newer.created_at > ${startedAt})`)
        .orderBy("id").limit(batch).execute() as Array<{ id: string; last_message_preview: string }>;
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        const updated = await db.updateTable("chats").set({ last_message_preview: stripSlackPreview(row.last_message_preview) })
          .where("id", "=", row.id).where("last_message_preview", "=", row.last_message_preview).returning("id").executeTakeFirst();
        if (updated) result.previews += 1;
      }
    }
  }

  if (result.failures === 0 && result.deferred === 0) {
    await db.insertInto("slack_storage_scrub").values({ owner_id: options.ownerId, version: SLACK_STORAGE_SCRUB_VERSION, completed_at: (options.now ?? (() => new Date()))() })
      .onConflict((oc) => oc.column("owner_id").doUpdateSet({ version: SLACK_STORAGE_SCRUB_VERSION, completed_at: (options.now ?? (() => new Date()))() })).execute();
  }
  return result;
}

export interface SlackStoredContextAudit { inbox: number; brain: number; chatMessages: number; queuedTurns: number; previews: number; total: number }

/** Read-only count of rows that still hold fetched Slack thread context (expect 0 after the scrub). */
export async function auditSlackStoredContext(input: Kysely<unknown>): Promise<SlackStoredContextAudit> {
  const db = input as ScrubDb;
  const count = async (query: ReturnType<typeof sql<{ count: string }>>) => Number((await query.execute(db)).rows[0]?.count ?? 0);
  const inbox = await tableExists(db, "slack_company_inbox")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM slack_company_inbox WHERE position(${SLACK_THREAD_CONTEXT_MARKER} in request_text) > 0`) : 0;
  const brain = await tableExists(db, "company_brain_documents")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM company_brain_documents
        WHERE provenance = 'slack_thread' AND deleted_at IS NULL AND position(${SLACK_BRAIN_THREAD_CONTEXT_MARKER} in text) > 0`) : 0;
  // Every Slack Chat, not only mapped threads: mappings expire while Chats stay.
  const chatMessages = await tableExists(db, "chat_messages")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE role = 'user' AND ${slackChat(sql.ref("chat_id"))}
        AND position(${CHAT_MARKER_PROBE} in parts::text) > 0`) : 0;
  const queuedTurns = await tableExists(db, "chat_queued_turns")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_queued_turns WHERE ${slackChat(sql.ref("chat_id"))}
        AND position(${CHAT_MARKER_PROBE} in parts::text) > 0`) : 0;
  const previews = await tableExists(db, "chats")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE ${slackChat(sql.ref("id"))}
        AND position(${PREVIEW_THREAD_PROBE} in last_message_preview) > 0`) : 0;
  return { inbox, brain, chatMessages, queuedTurns, previews, total: inbox + brain + chatMessages + queuedTurns + previews };
}
