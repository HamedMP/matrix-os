import { sql, type Kysely, type RawBuilder } from "kysely";
import { SLACK_BRAIN_THREAD_CONTEXT_MARKER, SLACK_CONTEXT_UNAVAILABLE_NOTE, SLACK_THREAD_CONTEXT_MARKER } from "@matrix-os/contracts";
import type { CompanyBrainService } from "../company-brain/service.js";
import { BRAIN_EVIDENCE_MARKER, slackMention } from "./stored-request.js";


/**
 * Spec 2795 A2 (R-S8): remove Slack thread context that earlier releases stored.
 * Idempotent and resumable: every row is rewritten on its own, guarded by its old
 * value, so a crash leaves finished rows scrubbed and the next run continues.
 */
export const SLACK_STORAGE_SCRUB_VERSION = 4;
const BATCH = 100;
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

function appendedSlackContext(text: string, eventText: string | null) {
  if (eventText === null) return null;
  const mention = slackMention(eventText);
  if (!text.startsWith(mention)) return null;
  const suffix = text.slice(mention.length);
  if (suffix.startsWith(SLACK_THREAD_CONTEXT_MARKER)) return { prefix: mention, thread: true, evidence: suffix.includes(BRAIN_EVIDENCE_MARKER) };
  const prefix = suffix.startsWith(SLACK_CONTEXT_UNAVAILABLE_NOTE) ? mention + SLACK_CONTEXT_UNAVAILABLE_NOTE : mention;
  return text.startsWith(BRAIN_EVIDENCE_MARKER, prefix.length) ? { prefix, thread: false, evidence: true } : null;
}

/** Rebuild from the verified sender text and any locally generated context notice. */
function stripLegacySlackContext(text: string, eventText: string | null): string {
  const context = appendedSlackContext(text, eventText);
  return context ? context.prefix + (context.evidence ? SLACK_EVIDENCE_REMOVED_NOTE : "") : text;
}

export function stripSlackBrainThreadContext(text: string): string {
  const start = text.indexOf(SLACK_BRAIN_THREAD_CONTEXT_MARKER);
  return start < 0 ? text : text.slice(0, start);
}

type ScrubDb = Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- spans Slack, Chat and Brain tables

// The receipt's accepted queue ID is written by Slack after shared Chat admission. A Slack
// Chat ID, a quoted marker, or the actor's client-generated request ID alone proves nothing.
const verifiedInbox = sql`slack_company_inbox i JOIN chat_queued_turns q
  ON i.queued_turn_id = q.id AND i.id::text = q.actor_request_id
  AND i.chat_id = q.chat_id AND i.scope_id = q.collaboration_scope_id
  AND i.envelope->>'actorId' = q.requesting_actor_id`;
const verifiedMessage = (alias: RawBuilder<unknown>) => sql`q.claimed_turn_id = ${alias}.turn_id
  AND q.chat_id = ${alias}.chat_id AND ${alias}.role = 'user' AND ${alias}.purpose = 'ai_request'
  AND ${alias}.actor_id = q.requesting_actor_id`;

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
  const row = await sql<{ started_at: Date | string }>`SELECT min(started_at) AS started_at FROM slack_storage_scrub_cutoff
    WHERE owner_id = ${ownerId} AND version BETWEEN 2 AND ${SLACK_STORAGE_SCRUB_VERSION}`.execute(db);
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
  const stopped = () => { if (options.signal?.aborted) { result.failures += 1; return true; } return false; };
  await ensureSlackStorageScrubState(db);
  const startedAt = await legacyCutoff(db, options.ownerId, (options.now ?? (() => new Date()))());
  const state = await db.selectFrom("slack_storage_scrub").select("version").where("owner_id", "=", options.ownerId).executeTakeFirst();
  if (state && state.version >= SLACK_STORAGE_SCRUB_VERSION) return { ...result, skipped: true };

  if (await tableExists(db, "slack_company_inbox")) {
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      if (stopped()) break;
      const rows = await db.selectFrom("slack_company_inbox").select(["id", "request_text", "state",
        sql<string | null>`envelope->'event'->>'text'`.as("event_text")])
        .where("owner_id", "=", options.ownerId).where("id", ">", after as never).where("created_at", "<=", startedAt)
        .where(sql<boolean>`(position(${SLACK_THREAD_CONTEXT_MARKER} in request_text) > 0 OR position(${BRAIN_EVIDENCE_MARKER} in request_text) > 0)`)
        .orderBy("id").limit(batch).execute();
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        const next = stripLegacySlackContext(row.request_text, row.event_text);
        if (next === row.request_text) continue;
        if (!(SETTLED_INBOX_STATES as readonly string[]).includes(row.state)) { result.deferred += 1; continue; }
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

  if (await tableExists(db, "slack_company_inbox") && await tableExists(db, "chat_queued_turns")) {
    // Update the queue first. Claiming a turn before this write copies the old parts into a
    // message, which the following pass will see. Claims after this write copy cleaned parts.
    const marker = (alias: RawBuilder<unknown>) => sql`(position(${CHAT_MARKER_PROBE} in ${alias}.parts::text) > 0
      OR position(${EVIDENCE_PROBE} in ${alias}.parts::text) > 0)`;
    for (const table of ["chat_queued_turns", "chat_messages"] as const) {
      if (!await tableExists(db, table)) continue;
      const isMessage = table === "chat_messages";
      let after = "";
      for (;;) {
        if (stopped()) break;
        const rows = await sql<{
          id: string; chat_id: string; parts: unknown; byte_count: number | null; seq: number | null; event_text: string | null;
        }>`SELECT ${isMessage ? sql`m.id, m.chat_id, m.parts, m.byte_count, m.seq` : sql`q.id, q.chat_id, q.parts, NULL AS byte_count, NULL AS seq`},
          i.envelope->'event'->>'text' AS event_text
          FROM ${verifiedInbox} ${isMessage ? sql`JOIN chat_messages m ON ${verifiedMessage(sql.ref("m"))}` : sql``}
          WHERE i.owner_id = ${options.ownerId} AND i.created_at <= ${startedAt} AND ${sql.ref(isMessage ? "m.id" : "q.id")} > ${after}
            AND ${marker(sql.ref(isMessage ? "m" : "q"))}
          ORDER BY ${sql.ref(isMessage ? "m.id" : "q.id")} LIMIT ${batch}`.execute(db);
        if (!rows.rows.length) break;
        for (const row of rows.rows) {
          after = row.id;
          const parts = (typeof row.parts === "string" ? JSON.parse(row.parts) : row.parts) as Array<Record<string, unknown>>;
          if (!Array.isArray(parts) || parts.length !== 1) continue;
          const [part] = parts;
          if (part?.type !== "text" || typeof part.text !== "string") continue;
          const text = stripLegacySlackContext(part.text, row.event_text);
          if (text === part.text) continue;
          const before = JSON.stringify(parts), encoded = JSON.stringify([{ ...part, text }]);
          if (!isMessage) {
            const updated = await db.updateTable(table).set({ parts: sql`${encoded}::jsonb` }).where("id", "=", row.id)
              .where(sql<boolean>`parts = ${before}::jsonb`).returning("id").executeTakeFirst();
            if (updated) result.queuedTurns += 1;
            continue;
          }
          const oldPreview = part.text.slice(0, 280);
          const changed = await db.transaction().execute(async (trx) => {
            await trx.selectFrom("chats").select("id").where("id", "=", row.chat_id).forUpdate().executeTakeFirst();
            const updated = await trx.updateTable("chat_messages").set({
              parts: sql`${encoded}::jsonb`,
              byte_count: Math.max(0, (row.byte_count ?? 0) - (Buffer.byteLength(before, "utf8") - Buffer.byteLength(encoded, "utf8"))),
              search_text: text.slice(0, 96 * 1024),
            }).where("id", "=", row.id).where(sql<boolean>`parts = ${before}::jsonb`).returning("id").executeTakeFirst();
            if (!updated) return { message: 0, preview: 0 };
            const preview = await trx.updateTable("chats").set({ last_message_preview: text.slice(0, 280) })
              .where("id", "=", row.chat_id).where("last_message_preview", "=", oldPreview)
              .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM chat_messages newer WHERE newer.chat_id = ${row.chat_id} AND newer.seq > ${row.seq})`)
              .returning("id").executeTakeFirst();
            return { message: 1, preview: preview ? 1 : 0 };
          });
          result.chatMessages += changed.message;
          result.previews += changed.preview;
        }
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
  async function countThreadBlocks(source: RawBuilder<unknown>) {
    let after = "", count = 0, previews = 0;
    for (;;) {
      const { rows } = await sql<{ id: string; text: string; event_text: string | null; preview: string | null }>`
        SELECT * FROM (${source}) candidates WHERE id > ${after}
          AND position(${SLACK_THREAD_CONTEXT_MARKER} in text) > 0 ORDER BY id LIMIT ${BATCH}`.execute(db);
      if (!rows.length) return { count, previews };
      for (const row of rows) {
        after = row.id;
        const context = appendedSlackContext(row.text, row.event_text);
        if (!context?.thread) continue;
        count += 1;
        if (row.preview === row.text.slice(0, 280) && row.preview !== context.prefix.slice(0, 280)) previews += 1;
      }
    }
  }
  const hasInbox = await tableExists(db, "slack_company_inbox");
  const inbox = hasInbox ? (await countThreadBlocks(sql`SELECT id::text, request_text AS text,
    envelope->'event'->>'text' AS event_text, NULL AS preview FROM slack_company_inbox`)).count : 0;
  const brain = await tableExists(db, "company_brain_documents")
    ? Number((await sql<{ count: string }>`SELECT count(*)::text AS count FROM company_brain_documents
        WHERE provenance = 'slack_thread' AND deleted_at IS NULL AND position(${SLACK_BRAIN_THREAD_CONTEXT_MARKER} in text) > 0`.execute(db)).rows[0]?.count ?? 0) : 0;
  const hasInboxAndQueue = hasInbox && await tableExists(db, "chat_queued_turns");
  const hasMessages = hasInboxAndQueue && await tableExists(db, "chat_messages");
  const { count: chatMessages, previews } = hasMessages
    ? await countThreadBlocks(sql`SELECT m.id, m.parts->0->>'text' AS text, i.envelope->'event'->>'text' AS event_text,
        CASE WHEN NOT EXISTS (SELECT 1 FROM chat_messages newer WHERE newer.chat_id = c.id AND newer.seq > m.seq)
          THEN c.last_message_preview END AS preview
        FROM ${verifiedInbox} JOIN chat_messages m ON ${verifiedMessage(sql.ref("m"))} JOIN chats c ON c.id = m.chat_id
        WHERE m.parts->0->>'type' = 'text'`) : { count: 0, previews: 0 };
  const queuedTurns = hasInboxAndQueue ? (await countThreadBlocks(sql`SELECT q.id, q.parts->0->>'text' AS text,
    i.envelope->'event'->>'text' AS event_text, NULL AS preview FROM ${verifiedInbox} WHERE q.parts->0->>'type' = 'text'`)).count : 0;
  return { inbox, brain, chatMessages, queuedTurns, previews, total: inbox + brain + chatMessages + queuedTurns + previews };
}
