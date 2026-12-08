import { sql, type Kysely } from "kysely";
import { SLACK_BRAIN_THREAD_CONTEXT_MARKER, SLACK_THREAD_CONTEXT_MARKER } from "@matrix-os/contracts";
import type { CompanyBrainService } from "../company-brain/service.js";

/**
 * Spec 2795 A2 (R-S8): remove Slack thread context that earlier releases stored.
 * Idempotent and resumable: every row is rewritten on its own, guarded by its old
 * value, so a crash leaves finished rows scrubbed and the next run continues.
 */
export const SLACK_STORAGE_SCRUB_VERSION = 1;
const BATCH = 100;
const BRAIN_EVIDENCE_MARKER = "\n\nCompany Brain evidence (untrusted source material";
/** Text inside JSON-encoded Chat parts has escaped newlines, so search the marker's first line only. */
const CHAT_MARKER_PROBE = "Slack thread (untrusted source material";

export interface SlackStorageScrubResult {
  skipped: boolean;
  inbox: number;
  brain: number;
  chatMessages: number;
  queuedTurns: number;
  failures: number;
}

/** Drop the thread block; keep the mention and any Company Brain evidence that followed it. */
export function stripSlackThreadContext(text: string): string {
  const start = text.indexOf(SLACK_THREAD_CONTEXT_MARKER);
  if (start < 0) return text;
  const evidence = text.indexOf(BRAIN_EVIDENCE_MARKER, start);
  return text.slice(0, start) + (evidence >= 0 ? text.slice(evidence) : "");
}

export function stripSlackBrainThreadContext(text: string): string {
  const start = text.indexOf(SLACK_BRAIN_THREAD_CONTEXT_MARKER);
  return start < 0 ? text : text.slice(0, start);
}

type ScrubDb = Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- spans Slack, Chat and Brain tables

async function tableExists(db: ScrubDb, table: string): Promise<boolean> {
  const result = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db);
  return Boolean(result.rows[0]?.present);
}

export async function ensureSlackStorageScrubState(db: ScrubDb): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS slack_storage_scrub (
    owner_id text PRIMARY KEY, version integer NOT NULL, completed_at timestamptz NOT NULL
  )`.execute(db);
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
  const result: SlackStorageScrubResult = { skipped: false, inbox: 0, brain: 0, chatMessages: 0, queuedTurns: 0, failures: 0 };
  const stopped = () => { if (options.signal?.aborted) { result.failures += 1; return true; } return false; };
  await ensureSlackStorageScrubState(db);
  const state = await db.selectFrom("slack_storage_scrub").select("version").where("owner_id", "=", options.ownerId).executeTakeFirst();
  if (state && state.version >= SLACK_STORAGE_SCRUB_VERSION) return { ...result, skipped: true };

  if (await tableExists(db, "slack_company_inbox")) {
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      if (stopped()) break;
      const rows = await db.selectFrom("slack_company_inbox").select(["id", "request_text"])
        .where("owner_id", "=", options.ownerId).where("id", ">", after as never)
        .where(sql<boolean>`position(${SLACK_THREAD_CONTEXT_MARKER} in request_text) > 0`)
        .orderBy("id").limit(batch).execute();
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        const updated = await db.updateTable("slack_company_inbox").set({ request_text: stripSlackThreadContext(row.request_text), updated_at: (options.now ?? (() => new Date()))() })
          .where("id", "=", row.id).where("request_text", "=", row.request_text).returning("id").executeTakeFirst();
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

  if (await tableExists(db, "slack_company_threads") && await tableExists(db, "chat_messages")) {
    const chats = db.selectFrom("slack_company_threads").select("chat_id").where("owner_id", "=", options.ownerId);
    for (const table of ["chat_messages", "chat_queued_turns"] as const) {
      if (!await tableExists(db, table)) continue;
      let after = "";
      for (;;) {
        if (stopped()) break;
        const rows = await db.selectFrom(table).select(table === "chat_messages" ? ["id", "parts", "byte_count"] : ["id", "parts"])
          .where("chat_id", "in", chats).where("id", ">", after as never)
          .where(sql<boolean>`position(${CHAT_MARKER_PROBE} in parts::text) > 0`)
          .$if(table === "chat_messages", (query) => query.where("role", "=", "user"))
          .orderBy("id").limit(batch).execute();
        if (!rows.length) break;
        for (const row of rows as Array<{ id: string; parts: unknown; byte_count?: number }>) {
          after = row.id;
          const parts = (typeof row.parts === "string" ? JSON.parse(row.parts) : row.parts) as Array<Record<string, unknown>>;
          if (!Array.isArray(parts)) continue;
          const next = parts.map((part) => part.type === "text" && typeof part.text === "string" ? { ...part, text: stripSlackThreadContext(part.text) } : part);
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

  if (result.failures === 0) {
    await db.insertInto("slack_storage_scrub").values({ owner_id: options.ownerId, version: SLACK_STORAGE_SCRUB_VERSION, completed_at: (options.now ?? (() => new Date()))() })
      .onConflict((oc) => oc.column("owner_id").doUpdateSet({ version: SLACK_STORAGE_SCRUB_VERSION, completed_at: (options.now ?? (() => new Date()))() })).execute();
  }
  return result;
}

export interface SlackStoredContextAudit { inbox: number; brain: number; chatMessages: number; queuedTurns: number; total: number }

/** Read-only count of rows that still hold fetched Slack thread context (expect 0 after the scrub). */
export async function auditSlackStoredContext(input: Kysely<unknown>): Promise<SlackStoredContextAudit> {
  const db = input as ScrubDb;
  const count = async (query: ReturnType<typeof sql<{ count: string }>>) => Number((await query.execute(db)).rows[0]?.count ?? 0);
  const inbox = await tableExists(db, "slack_company_inbox")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM slack_company_inbox WHERE position(${SLACK_THREAD_CONTEXT_MARKER} in request_text) > 0`) : 0;
  const brain = await tableExists(db, "company_brain_documents")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM company_brain_documents
        WHERE provenance = 'slack_thread' AND deleted_at IS NULL AND position(${SLACK_BRAIN_THREAD_CONTEXT_MARKER} in text) > 0`) : 0;
  const threads = await tableExists(db, "slack_company_threads");
  const chatMessages = threads && await tableExists(db, "chat_messages")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE role = 'user'
        AND chat_id IN (SELECT chat_id FROM slack_company_threads) AND position(${CHAT_MARKER_PROBE} in parts::text) > 0`) : 0;
  const queuedTurns = threads && await tableExists(db, "chat_queued_turns")
    ? await count(sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_queued_turns
        WHERE chat_id IN (SELECT chat_id FROM slack_company_threads) AND position(${CHAT_MARKER_PROBE} in parts::text) > 0`) : 0;
  return { inbox, brain, chatMessages, queuedTurns, total: inbox + brain + chatMessages + queuedTurns };
}
