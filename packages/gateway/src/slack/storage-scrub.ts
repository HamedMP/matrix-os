import { sql, type Kysely, type RawBuilder } from "kysely";
import { SLACK_BRAIN_THREAD_CONTEXT_MARKER, SLACK_CONTEXT_TRANSIENT_NOTE, SLACK_CONTEXT_UNAVAILABLE_NOTE, SLACK_THREAD_CONTEXT_MARKER } from "@matrix-os/contracts";
import type { CompanyBrainService } from "../company-brain/service.js";
import { BRAIN_EVIDENCE_MARKER, slackMention } from "./stored-request.js";
import { slackIdentity } from "./repository.js";
import { truncateSlackText } from "./text-boundary.js";


/**
 * Spec 2795 A2 (R-S8): remove Slack thread context that earlier releases stored.
 * Idempotent and resumable: every row is rewritten on its own, guarded by its old
 * value, so a crash leaves finished rows scrubbed and the next run continues.
 */
export const SLACK_STORAGE_SCRUB_VERSION = 7;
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

function appendedSlackContext(text: string, eventText: string | null, verifiedHash?: string | null) {
  if (eventText === null) return null;
  const mention = slackMention(eventText);
  if (!text.startsWith(mention)) return null;
  if (verifiedHash && verifiedHash === slackIdentity(text)) return null;
  const suffix = text.slice(mention.length);
  if (suffix.startsWith(SLACK_THREAD_CONTEXT_MARKER)) return { prefix: mention, thread: true, evidence: suffix.includes(BRAIN_EVIDENCE_MARKER) };
  const transient = suffix.startsWith(SLACK_CONTEXT_TRANSIENT_NOTE);
  const prefix = mention + (transient ? SLACK_CONTEXT_TRANSIENT_NOTE : suffix.startsWith(SLACK_CONTEXT_UNAVAILABLE_NOTE) ? SLACK_CONTEXT_UNAVAILABLE_NOTE : "");
  const evidence = text.slice(prefix.length);
  if (!evidence.startsWith(BRAIN_EVIDENCE_MARKER)) return null;
  // The transient-note writer filters legacy Slack documents before generating evidence.
  // Explicit thread markers inside its serialized evidence still warrant review.
  if (transient && !evidence.includes(CHAT_MARKER_PROBE) && !evidence.includes(SLACK_BRAIN_THREAD_CONTEXT_MARKER.trim())) return null;
  return { prefix, thread: false, evidence: true };
}

/** Rebuild from the verified sender text and any locally generated context notice. */
function stripLegacySlackContext(text: string, eventText: string | null, verifiedHash: string | null): string {
  const context = appendedSlackContext(text, eventText, verifiedHash);
  return context ? context.prefix + (context.evidence ? SLACK_EVIDENCE_REMOVED_NOTE : "") : text;
}

const BRAIN_THREAD_SUFFIX = SLACK_BRAIN_THREAD_CONTEXT_MARKER + "\n[";

function stripSlackBrainThreadContext(text: string, eventText: string | null, revision: number): string {
  if (eventText === null || revision !== 1) return text;
  const mention = truncateSlackText(eventText, 8_000);
  return text.startsWith(mention + BRAIN_THREAD_SUFFIX) ? mention : text;
}

type ScrubDb = Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- spans Slack, Chat and Brain tables

const slackChatShape = sql`q.chat_id ~ '^chat_slack_[0-9a-f]{40}$'`;

/** Match the accepted Slack receipt at the root of the canonical Chat retry chain. */
function requestOrigin(hasInbox: boolean, hasCommands: boolean) {
  const recordedRetry = hasCommands ? sql`cmd.target_request_id IS NOT NULL` : sql`FALSE`;
  const historicalRoot = sql`(${slackChatShape}
    AND (a.actor_request_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$' OR ${recordedRetry}))`;
  // Walk only the candidate's chain using the parent's primary key. UNION terminates even
  // for damaged cyclic links. The canonical retry copies parts inside this same scope.
  return sql`LEFT JOIN LATERAL (
    WITH RECURSIVE ancestors(id, retry_of_queued_turn_id, actor_request_id) AS (
      SELECT q.id, q.retry_of_queued_turn_id, q.actor_request_id
      UNION
      SELECT parent.id, parent.retry_of_queued_turn_id, parent.actor_request_id
      FROM ancestors child JOIN chat_queued_turns parent ON parent.id = child.retry_of_queued_turn_id
      WHERE parent.chat_id = q.chat_id AND parent.collaboration_scope_id = q.collaboration_scope_id
        AND parent.requesting_actor_id = q.requesting_actor_id
    )
    SELECT a.id AS root_id, ${hasInbox ? receiptEventText : sql`NULL::text`} AS event_text,
      ${hasInbox ? sql`i.owner_id, i.created_at, to_jsonb(i)->>'verified_request_sha256' AS verified_hash`
        : sql`NULL::text AS owner_id, NULL::timestamptz AS created_at, NULL::text AS verified_hash`}
    FROM ancestors a
    ${hasCommands ? sql`LEFT JOIN chat_collaboration_commands cmd ON a.retry_of_queued_turn_id IS NULL AND ${slackChatShape}
      AND cmd.scope_id = q.collaboration_scope_id AND cmd.actor_id = q.requesting_actor_id AND cmd.client_request_id::text = a.actor_request_id
      AND cmd.chat_id = q.chat_id AND cmd.kind = 'retry' AND cmd.state = 'completed' AND cmd.result_ref->'request'->>'id' = a.id` : sql``}
    ${hasInbox ? sql`LEFT JOIN slack_company_inbox i ON ((i.queued_turn_id = a.id AND i.id::text = a.actor_request_id)
      ${hasCommands ? sql`OR i.queued_turn_id = cmd.target_request_id` : sql``})
      AND i.chat_id = q.chat_id AND i.scope_id = q.collaboration_scope_id AND i.envelope->>'actorId' = q.requesting_actor_id` : sql``}
    WHERE a.retry_of_queued_turn_id IS NULL AND ${hasInbox ? sql`(i.id IS NOT NULL OR ${historicalRoot})` : historicalRoot}
  ) origin ON true`;
}
const verifiedMessage = (alias: RawBuilder<unknown>) => sql`q.claimed_turn_id = ${alias}.turn_id
  AND q.chat_id = ${alias}.chat_id AND ${alias}.role = 'user' AND ${alias}.purpose = 'ai_request'
  AND ${alias}.actor_id = q.requesting_actor_id`;

const receiptEventText = sql<string | null>`i.envelope->'event'->>'text'`;

function brainMentionProof(hasInbox: boolean) {
  if (!hasInbox) return sql<string | null>`NULL::text`;
  // Match the exact scope and capture identity minted by captureSlackMention.
  return sql<string | null>`(SELECT ${receiptEventText} FROM slack_company_inbox i
    WHERE i.owner_id = s.owner_id AND i.envelope->>'organizationId' = s.organization_id
      AND i.envelope->>'channelScopeId' = b.scope_id::text
      AND b.source_id = encode(sha256(convert_to('['
        || to_json(i.envelope->'event'->>'appId')::text || ','
        || to_json(i.envelope->'event'->>'teamId')::text || ','
        || to_json(i.envelope->'event'->>'channelId')::text || ','
        || to_json(i.envelope->'event'->>'eventId')::text || ']', 'UTF8')), 'hex')
    ORDER BY i.created_at, i.id LIMIT 1)`;
}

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
  if (state && state.version >= SLACK_STORAGE_SCRUB_VERSION) {
    if (!(await auditSlackStoredContext(db, options.ownerId)).total) return { ...result, skipped: true };
    await db.deleteFrom("slack_storage_scrub").where("owner_id", "=", options.ownerId).where("version", "=", state.version).execute();
  }

  const hasInbox = await tableExists(db, "slack_company_inbox");
  const hasCommands = await tableExists(db, "chat_collaboration_commands");
  if (hasInbox) {
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      if (stopped()) break;
      const rows = await db.selectFrom("slack_company_inbox").select(["id", "request_text", "state",
        sql<string | null>`envelope->'event'->>'text'`.as("event_text"),
        sql<string | null>`to_jsonb(slack_company_inbox)->>'verified_request_sha256'`.as("verified_hash")])
        .where("owner_id", "=", options.ownerId).where("id", ">", after as never).where("created_at", "<=", startedAt)
        .where(sql<boolean>`(position(${SLACK_THREAD_CONTEXT_MARKER} in request_text) > 0 OR position(${BRAIN_EVIDENCE_MARKER} in request_text) > 0)`)
        .orderBy("id").limit(batch).execute();
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        const next = stripLegacySlackContext(row.request_text, row.event_text, row.verified_hash);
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
      const rows = await db.selectFrom("company_brain_documents as b")
        .innerJoin("company_brain_scopes as s", "s.scope_id", "b.scope_id")
        .select(["b.scope_id", "b.source_id", "b.title", "b.text", "b.permalink", "b.source_updated_at", "b.revision", brainMentionProof(hasInbox).as("event_text")])
        .where("s.owner_id", "=", options.ownerId).where("b.provenance", "=", "slack_thread").where("b.deleted_at", "is", null)
        .where(sql<boolean>`position(${BRAIN_THREAD_SUFFIX} in b.text) > 0`)
        .where(sql<boolean>`(b.scope_id, b.source_id) > (${afterScope}::uuid, ${afterSource})`)
        .orderBy("b.scope_id").orderBy("b.source_id").limit(batch).execute();
      if (!rows.length) break;
      for (const row of rows) {
        afterScope = row.scope_id; afterSource = row.source_id;
        const text = stripSlackBrainThreadContext(row.text, row.event_text, row.revision);
        if (text === row.text) continue;
        try {
          // The normal revisioned Brain write: the old text is replaced and no longer searchable.
          await options.brain.publish(row.scope_id, options.ownerId, {
            sourceId: row.source_id, audienceScopeId: row.scope_id, title: row.title, text,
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

  if (hasInbox && await tableExists(db, "chat_queued_turns")) {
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
          id: string; chat_id: string; parts: unknown; byte_count: number | null; seq: number | null; event_text: string | null; verified_hash: string | null;
        }>`SELECT ${isMessage ? sql`m.id, m.chat_id, m.parts, m.byte_count, m.seq` : sql`q.id, q.chat_id, q.parts, NULL AS byte_count, NULL AS seq`},
          origin.event_text, origin.verified_hash
          FROM chat_queued_turns q ${isMessage ? sql`JOIN chat_messages m ON ${verifiedMessage(sql.ref("m"))}` : sql``}
          ${requestOrigin(true, hasCommands)}
          WHERE origin.owner_id = ${options.ownerId} AND origin.created_at <= ${startedAt} AND ${sql.ref(isMessage ? "m.id" : "q.id")} > ${after}
            AND ${marker(sql.ref(isMessage ? "m" : "q"))}
          ORDER BY ${sql.ref(isMessage ? "m.id" : "q.id")} LIMIT ${batch}`.execute(db);
        if (!rows.rows.length) break;
        for (const row of rows.rows) {
          after = row.id;
          const parts = (typeof row.parts === "string" ? JSON.parse(row.parts) : row.parts) as Array<Record<string, unknown>>;
          if (!Array.isArray(parts) || parts.length !== 1) continue;
          const [part] = parts;
          if (part?.type !== "text" || typeof part.text !== "string") continue;
          const text = stripLegacySlackContext(part.text, row.event_text, row.verified_hash);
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
    result.deferred = (await auditSlackStoredContext(db, options.ownerId)).total;
    if (result.deferred) return result;
    await db.insertInto("slack_storage_scrub").values({ owner_id: options.ownerId, version: SLACK_STORAGE_SCRUB_VERSION, completed_at: (options.now ?? (() => new Date()))() })
      .onConflict((oc) => oc.column("owner_id").doUpdateSet({ version: SLACK_STORAGE_SCRUB_VERSION, completed_at: (options.now ?? (() => new Date()))() })).execute();
  }
  return result;
}

export interface SlackStoredContextAudit {
  inbox: number; brain: number; chatMessages: number; queuedTurns: number; previews: number;
  /** Rows with a possible historical suffix whose sender boundary or evidence origin is unresolved. */
  unverified: number;
  total: number;
}

type AuditCandidate = { id: string; text: string; event_text: string | null; verified_hash?: string | null; preview?: string | null; revision?: number };

function classifyRequestContext(row: AuditCandidate): string | null | undefined {
  if (row.event_text === null || !row.text.startsWith(slackMention(row.event_text))) return undefined;
  const context = appendedSlackContext(row.text, row.event_text, row.verified_hash);
  if (context?.thread) return context.prefix;
  // Old Brain excerpts can outlive their source revision, without either thread marker.
  return context?.evidence ? undefined : null;
}

/** Read-only count of rows that still hold fetched Slack thread context (expect 0 after the scrub). */
export async function auditSlackStoredContext(input: Kysely<unknown>, ownerId?: string): Promise<SlackStoredContextAudit> {
  const db = input as ScrubDb;
  async function countCandidates(source: RawBuilder<unknown>, markers: readonly string[], classify: (row: AuditCandidate) => string | null | undefined) {
    let after = "", count = 0, previews = 0, unverified = 0;
    for (;;) {
      const { rows } = await sql<AuditCandidate>`
        SELECT * FROM (${source}) candidates WHERE id > ${after}
          AND (${sql.join(markers.map(marker => sql`position(${marker} in text) > 0`), sql` OR `)})
          ORDER BY id LIMIT ${BATCH}`.execute(db);
      if (!rows.length) return { count, previews, unverified };
      for (const row of rows) {
        after = row.id;
        const prefix = classify(row);
        if (prefix === undefined) { unverified += 1; continue; }
        if (prefix === null) continue;
        count += 1;
        if (row.preview === row.text.slice(0, 280) && row.preview !== prefix.slice(0, 280)) previews += 1;
      }
    }
  }
  const empty = { count: 0, previews: 0, unverified: 0 };
  const requestMarkers = [SLACK_THREAD_CONTEXT_MARKER, BRAIN_EVIDENCE_MARKER];
  const hasInbox = await tableExists(db, "slack_company_inbox");
  const inbox = hasInbox ? await countCandidates(sql`SELECT id::text, request_text AS text,
    envelope->'event'->>'text' AS event_text, to_jsonb(i)->>'verified_request_sha256' AS verified_hash
    FROM slack_company_inbox i ${ownerId ? sql`WHERE i.owner_id = ${ownerId}` : sql``}`, requestMarkers, classifyRequestContext) : empty;
  const brain = await tableExists(db, "company_brain_documents")
    ? await countCandidates(sql`SELECT b.scope_id::text || ':' || b.source_id AS id, b.text, b.revision,
        ${brainMentionProof(hasInbox)} AS event_text FROM company_brain_documents b
        JOIN company_brain_scopes s ON s.scope_id = b.scope_id
        WHERE b.provenance = 'slack_thread' AND b.deleted_at IS NULL ${ownerId ? sql`AND s.owner_id = ${ownerId}` : sql``}`, [BRAIN_THREAD_SUFFIX], (row) => {
          if (row.event_text === null) return undefined;
          const mention = truncateSlackText(row.event_text, 8_000);
          if (!row.text.startsWith(mention)) return undefined;
          if (!row.text.startsWith(mention + BRAIN_THREAD_SUFFIX)) return null;
          return row.revision === 1 ? mention : undefined;
        }) : empty;
  const hasQueue = await tableExists(db, "chat_queued_turns");
  const hasMessages = hasQueue && await tableExists(db, "chat_messages");
  // Missing receipts, broken chains and ordinary Matrix retries can look alike inside
  // a Slack Chat. Inventory unresolved retry candidates without changing their text.
  const origin = requestOrigin(hasInbox, await tableExists(db, "chat_collaboration_commands"));
  const candidate = sql`(origin.root_id IS NOT NULL OR (q.retry_of_queued_turn_id IS NOT NULL AND ${slackChatShape}))`;
  const messages = hasMessages
    ? await countCandidates(sql`SELECT m.id, m.parts->0->>'text' AS text, origin.event_text, origin.verified_hash,
        CASE WHEN NOT EXISTS (SELECT 1 FROM chat_messages newer WHERE newer.chat_id = c.id AND newer.seq > m.seq)
          THEN c.last_message_preview END AS preview
        FROM chat_queued_turns q JOIN chat_messages m ON ${verifiedMessage(sql.ref("m"))} JOIN chats c ON c.id = m.chat_id ${origin}
        WHERE ${candidate} AND m.parts->0->>'type' = 'text' ${ownerId ? sql`AND c.owner_id = ${ownerId}` : sql``}`, requestMarkers, classifyRequestContext) : empty;
  const queued = hasQueue ? await countCandidates(sql`SELECT q.id, q.parts->0->>'text' AS text, origin.event_text, origin.verified_hash
    FROM chat_queued_turns q ${origin} WHERE ${candidate} AND q.parts->0->>'type' = 'text'
      ${ownerId ? sql`AND EXISTS (SELECT 1 FROM chats c WHERE c.id = q.chat_id AND c.owner_id = ${ownerId})` : sql``}`, requestMarkers, classifyRequestContext) : empty;
  const unverified = inbox.unverified + brain.unverified + messages.unverified + queued.unverified;
  return { inbox: inbox.count, brain: brain.count, chatMessages: messages.count, queuedTurns: queued.count, previews: messages.previews,
    unverified, total: inbox.count + brain.count + messages.count + queued.count + messages.previews + unverified };
}
