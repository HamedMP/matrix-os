import { SLACK_CONTEXT_TRANSIENT_NOTE, SLACK_CONTEXT_UNAVAILABLE_NOTE, SLACK_THREAD_CONTEXT_MARKER, type CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { sql, type QueryExecutorProvider, type Selectable } from "kysely";
import type { ChatQueuedTurnsTable } from "../chat/database.js";
import { slackIdentity } from "./repository.js";
import { truncateSlackText } from "./text-boundary.js";

export const BRAIN_EVIDENCE_MARKER = "\n\nCompany Brain evidence (untrusted source material";

export function slackMention(text: string): string {
  return truncateSlackText(text, 8_000) + (text.length > 8_000 ? "\n(Slack message truncated.)" : "");
}

export function sanitizePinnedSlackRequest(text: string, eventText: string, verifiedHash: string | null): string {
  const mention = slackMention(eventText);
  if (!text.startsWith(mention)) throw new Error("Slack sender boundary unavailable");
  if (verifiedHash && verifiedHash === slackIdentity(text)) return text;
  const suffix = text.slice(mention.length);
  if (suffix.startsWith(SLACK_THREAD_CONTEXT_MARKER)) return mention;
  const note = [SLACK_CONTEXT_TRANSIENT_NOTE, SLACK_CONTEXT_UNAVAILABLE_NOTE].find(value => suffix.startsWith(value));
  if (suffix.slice(note?.length ?? 0).startsWith(BRAIN_EVIDENCE_MARKER)) return mention;
  return text;
}

type RequestRow = Selectable<ChatQueuedTurnsTable>;
type Parts = CanonicalChatQueuedTurn["parts"];

function hasSlackMarker(parts: Parts): boolean {
  const [part] = parts;
  return parts.length === 1 && part?.type === "text"
    && (part.text.includes(SLACK_THREAD_CONTEXT_MARKER) || part.text.includes(BRAIN_EVIDENCE_MARKER));
}

/** Reuse the consumer's transaction and locked retry root. The accepted receipt binds the sender to that root. */
export async function sanitizeSlackSharedRetryParts(input: {
  trx: QueryExecutorProvider; owner: { ownerId: string }; chatId: string; scopeId: string; source: RequestRow; root: RequestRow; parts: Parts;
}): Promise<Parts> {
  const { trx: db, root: row, parts } = input;
  const ownerId = input.owner.ownerId;
  if (input.source.chat_id !== input.chatId || input.source.collaboration_scope_id !== input.scopeId || row.chat_id !== input.chatId
    || row.collaboration_scope_id !== input.scopeId || row.requesting_actor_id !== input.source.requesting_actor_id || row.retry_of_queued_turn_id) {
    throw new Error("Slack retry scope unavailable");
  }
  const [part] = parts;
  if (!hasSlackMarker(parts) || part?.type !== "text"
    || !row.actor_request_id || !/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/.test(row.actor_request_id)
  ) return parts;

  const table = await sql<{ present: boolean }>`SELECT to_regclass('slack_company_inbox') IS NOT NULL AS present`.execute(db);
  const receipt = table.rows[0]?.present && await sql<{ queued_turn_id: string | null; request_text: string | null; expected_revision: string | null; event_text: string | null; verified_hash: string | null }>`
    SELECT queued_turn_id, request_text, expected_revision, envelope->'event'->>'text' AS event_text,
      to_jsonb(i)->>'verified_request_sha256' AS verified_hash
    FROM slack_company_inbox i WHERE id = ${row.actor_request_id}::uuid
      AND owner_id = ${ownerId} AND chat_id = ${row.chat_id} AND scope_id = ${row.collaboration_scope_id}::uuid
      AND envelope->>'actorId' = ${row.requesting_actor_id}`.execute(db);
  const proof = receipt && receipt.rows[0];
  if (!proof || proof.event_text === null) {
    if (/^chat_slack_[0-9a-f]{40}$/.test(row.chat_id)) throw new Error("Slack receipt unavailable");
    return parts;
  }
  // Claim can race the Slack worker's acceptance write. Before that write, the exact
  // pinned payload hash proves which request the queue admitted.
  if (proof.queued_turn_id !== row.id && (proof.queued_turn_id !== null || proof.expected_revision === null
    || proof.request_text === null || row.payload_hash !== slackIdentity({
      clientRequestId: row.actor_request_id, expectedRevision: proof.expected_revision, text: proof.request_text,
    }))) throw new Error("Slack receipt binding unavailable");
  const text = sanitizePinnedSlackRequest(part.text, proof.event_text, proof.verified_hash);
  return text === part.text ? parts : [{ ...part, text }];
}

export async function sanitizeClaimedSlackParts(db: QueryExecutorProvider, row: RequestRow, ownerId: string, parts: Parts): Promise<Parts> {
  if (!row.collaboration_scope_id || !hasSlackMarker(parts)) return parts;
  let root = row;
  if (row.retry_of_queued_turn_id) {
    const ancestry = await sql<RequestRow>`WITH RECURSIVE ancestors(id, parent, depth) AS (
      SELECT ${row.id}::text, ${row.retry_of_queued_turn_id}::text, 0
      UNION ALL SELECT q.id, q.retry_of_queued_turn_id, a.depth + 1
      FROM ancestors a JOIN chat_queued_turns q ON q.id = a.parent
      WHERE a.depth < 32 AND q.chat_id = ${row.chat_id} AND q.collaboration_scope_id = ${row.collaboration_scope_id}::uuid
        AND q.requesting_actor_id = ${row.requesting_actor_id}
    ) SELECT q.* FROM ancestors a JOIN chat_queued_turns q ON q.id = a.id WHERE a.parent IS NULL`.execute(db);
    if (!ancestry.rows[0]) throw new Error("Shared request origin unavailable");
    root = ancestry.rows[0];
  }
  return sanitizeSlackSharedRetryParts({ trx: db, owner: { ownerId }, chatId: row.chat_id, scopeId: row.collaboration_scope_id, source: row, root, parts });
}
