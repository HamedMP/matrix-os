import { sql, type Kysely } from "kysely";
import { NotificationDeferredError } from "./copy.js";
import type { NotificationDatabase } from "./schema.js";

/**
 * Agent inbox items as attention pushes (spec 2782 INB-10, program D24). WS-4 pushes
 * only what no other source already pushes: structured approvals, decision gates,
 * stalls and deadlocks. Coding-agent threads, chats and rabbits push themselves.
 * Read straight from the owner database (WS-4's `agent_inbox_items`, guarded when
 * the agents schema is not there), so the ledger stays the single push path.
 * Pushes carry generic copy only: never command text or agent output.
 */
export interface AgentNotification {
  ref: string;
  source: "agents";
  kind: "approval" | "question";
  agentItemId: string;
  approvalId?: string;
  chatId: null;
  runId: null;
  threadId: null;
  dedupeKey: string;
  createdAt: Date;
  expiresAt: Date;
  preview?: undefined;
}

interface ItemRow {
  id: string;
  source: string;
  source_ref: string;
  kind: string;
  state: string;
  created_at: Date | string;
  hold_until: Date | string | null;
}

const BATCH = 50;
const STALL_REMINDER_MS = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** Older items are in the inbox, not news: no push for them after a restart. */
const RECENT_MS = 60 * 60_000;
const QUALIFYING = sql`((i.source = 'approval' AND i.kind = 'approval') OR (i.source = 'watchdog' AND i.kind IN ('stalled','deadlock')) OR i.kind = 'decision')`;

function toNotification(row: ItemRow): AgentNotification {
  const createdAt = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  const hold = row.hold_until === null ? null : row.hold_until instanceof Date ? row.hold_until : new Date(row.hold_until);
  return {
    ref: row.id, source: "agents", kind: row.kind === "approval" ? "approval" : "question", agentItemId: row.id,
    ...(row.source === "approval" ? { approvalId: row.source_ref } : {}),
    chatId: null, runId: null, threadId: null, dedupeKey: `agents:${row.id}`, createdAt,
    // An approval can only apply within its hold; other items expire after a day.
    expiresAt: hold ?? new Date(createdAt.getTime() + DAY_MS),
  };
}

function missingAgentsSchema(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42P01";
}

/**
 * The WS-4 switch (spec 2782 Flags), bound by the agents module when it starts. The router is
 * built before that module and outlives a rollback, so it asks here on every pass: unbound or
 * off, agent items enter no ledger and go out as no push, though they stay in the database.
 */
let boundGate: (() => Promise<boolean>) | null = null;
export function bindAgentNotificationGate(gate: () => Promise<boolean>): () => void {
  boundGate = gate;
  return () => { if (boundGate === gate) boundGate = null; };
}
const boundGateEnabled = async () => (boundGate ? boundGate() : false);

export function createAgentNotificationSource(db: Kysely<NotificationDatabase>, ownerId: string, enabled: () => Promise<boolean> = boundGateEnabled) {
  let unavailableUntil = 0;
  // Fail closed: a gate that cannot answer pushes nothing.
  const gateEnabled = () => enabled().catch((error: unknown) => {
    console.warn("[notifications] agents gate unavailable:", error instanceof Error ? error.name : "unknown_error");
    return false;
  });
  async function query(now: number, extra: ReturnType<typeof sql>): Promise<ItemRow[]> {
    if (now < unavailableUntil) return [];
    try {
      const result = await sql<ItemRow>`SELECT i.id, i.source, i.source_ref, i.kind, i.state, i.created_at, a.hold_until
        FROM agent_inbox_items i
        LEFT JOIN agent_approvals a ON i.source = 'approval' AND a.owner_id = i.owner_id AND a.id::text = i.source_ref
        WHERE i.owner_id = ${ownerId} AND ${QUALIFYING} AND ${extra}
        ORDER BY i.created_at ASC LIMIT ${BATCH}`.execute(db);
      return result.rows;
    } catch (error: unknown) {
      // This computer has no agents schema yet (flag off): look again in a minute.
      if (missingAgentsSchema(error)) { unavailableUntil = now + 60_000; return []; }
      throw error;
    }
  }
  return {
    /** New open items with no ledger row yet, at most 50 per pass. */
    async recover(now: number): Promise<AgentNotification[]> {
      if (!await gateEnabled()) return [];
      const rows = await query(now, sql`i.state = 'open' AND i.created_at > ${new Date(now - RECENT_MS)}
        AND NOT EXISTS (SELECT 1 FROM notification_events e WHERE e.owner_id = i.owner_id AND e.dedupe_key = 'agents:' || i.id::text)`);
      // Reuse the delivery ledger: a second router or a restart reserves the same reminder.
      const reminders = await query(now, sql`i.source = 'watchdog' AND i.kind = 'stalled' AND i.state = 'open' AND i.read_at IS NULL
        AND i.created_at <= ${new Date(now - STALL_REMINDER_MS)} AND i.created_at > ${new Date(now - RECENT_MS)}
        AND EXISTS (SELECT 1 FROM notification_events e WHERE e.owner_id = i.owner_id AND e.dedupe_key = 'agents:' || i.id::text
          AND (e.state = 'pushed' OR (e.state IN ('open','delivered') AND e.delivered_device IS NOT NULL)))
        AND NOT EXISTS (SELECT 1 FROM notification_events e WHERE e.owner_id = i.owner_id AND e.dedupe_key = 'agents:' || i.id::text || ':reminder')`);
      const due = reminders.map(row => {
        const original = toNotification(row);
        return { ...original, createdAt: new Date(original.createdAt.getTime() + STALL_REMINDER_MS), dedupeKey: original.dedupeKey + ":reminder" };
      });
      return [...rows.map(toNotification), ...due].filter(row => row.expiresAt.getTime() > now);
    },
    /** The item behind a ledger row, while it still asks for the person. */
    async pending(agentItemId: string | null, now: number, reminder = false): Promise<AgentNotification | null> {
      if (!agentItemId) return null;
      // A rollout pause says nothing about whether the item has been answered.
      if (!await gateEnabled()) throw new NotificationDeferredError(now + 2_000);
      const rows = await query(now, sql`i.id = ${agentItemId}::uuid AND i.state = 'open' AND (NOT ${reminder} OR i.read_at IS NULL)`);
      const row = rows[0];
      return row ? toNotification(row) : null;
    },
  };
}
