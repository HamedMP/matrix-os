import { SLACK_CONTEXT_TRANSIENT_NOTE, SLACK_CONTEXT_UNAVAILABLE_NOTE, SLACK_THREAD_CONTEXT_MARKER, type CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import type { ChatDatabase, ChatQueuedTurnsTable } from "../chat/database.js";
import { slackIdentity } from "./repository.js";
import { truncateSlackText } from "./text-boundary.js";

export const BRAIN_EVIDENCE_MARKER = "\n\nCompany Brain evidence (untrusted source material";

export function slackMention(text: string): string {
  return truncateSlackText(text, 8_000) + (text.length > 8_000 ? "\n(Slack message truncated.)" : "");
}

export function sanitizePinnedSlackRequest(text: string, eventText: string): string {
  const mention = slackMention(eventText);
  // A sender can quote the headings in Slack. Only inspect the locally appended material.
  const sent = text.startsWith(mention) ? mention : "";
  const suffix = text.slice(sent.length);
  const thread = suffix.indexOf(SLACK_THREAD_CONTEXT_MARKER);
  if (thread >= 0) return sent + suffix.slice(0, thread);
  // The transient-context notes are emitted by the mention-only writer. Older pinned
  // evidence can also quote legacy thread documents even without a direct thread block.
  if (!suffix.startsWith(SLACK_CONTEXT_TRANSIENT_NOTE) && !suffix.startsWith(SLACK_CONTEXT_UNAVAILABLE_NOTE)) {
    const evidence = suffix.indexOf(BRAIN_EVIDENCE_MARKER);
    if (evidence >= 0) return sent + suffix.slice(0, evidence);
  }
  return text;
}

export async function sanitizeClaimedSlackParts(db: Kysely<ChatDatabase>, row: Selectable<ChatQueuedTurnsTable>,
  ownerId: string, parts: CanonicalChatQueuedTurn["parts"]): Promise<CanonicalChatQueuedTurn["parts"]> {
  const [part] = parts;
  if (parts.length !== 1 || part?.type !== "text" || !row.collaboration_scope_id
    || !row.actor_request_id || !/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/.test(row.actor_request_id)
    || (!part.text.includes(SLACK_THREAD_CONTEXT_MARKER) && !part.text.includes(BRAIN_EVIDENCE_MARKER))) return parts;

  const table = await sql<{ present: boolean }>`SELECT to_regclass('slack_company_inbox') IS NOT NULL AS present`.execute(db);
  if (!table.rows[0]?.present) return parts;
  const receipt = await sql<{ queued_turn_id: string | null; request_text: string | null; expected_revision: string | null; event_text: string | null }>`
    SELECT queued_turn_id, request_text, expected_revision, envelope->'event'->>'text' AS event_text
    FROM slack_company_inbox WHERE id = ${row.actor_request_id}::uuid
      AND owner_id = ${ownerId} AND chat_id = ${row.chat_id} AND scope_id = ${row.collaboration_scope_id}::uuid
      AND envelope->>'actorId' = ${row.requesting_actor_id}`.execute(db);
  const proof = receipt.rows[0];
  if (!proof || proof.event_text === null) return parts;
  // Claim can race the Slack worker's acceptance write. Before that write, the exact
  // pinned payload hash proves which request the queue admitted.
  if (proof.queued_turn_id !== row.id && (proof.queued_turn_id !== null || proof.expected_revision === null
    || proof.request_text !== part.text || row.payload_hash !== slackIdentity({
      clientRequestId: row.actor_request_id, expectedRevision: proof.expected_revision, text: part.text,
    }))) return parts;
  const text = sanitizePinnedSlackRequest(part.text, proof.event_text);
  return text === part.text ? parts : [{ ...part, text }];
}
