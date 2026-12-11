import { CanonicalChatRunActivitySchema, type CanonicalChatNavigationAction } from "@matrix-os/contracts";
import { sql } from "kysely";
import type { ChatOwner } from "./records.js";

type ApprovalRefs = { chatId: string; runId: string; approvalId: string };
export type PendingApprovalFileCount = (owner: ChatOwner, refs: ApprovalRefs) => 1 | undefined;

/** Project only events belonging to the active run in the owner-filtered page. */
export const navigationCurrentActionJoins = sql`
  LEFT JOIN LATERAL (
    SELECT requested.event FROM chat_run_events requested
    WHERE p.lifecycle = 'active' AND p.collaboration IS NULL
      AND active.status = 'waiting_for_approval' AND requested.run_id = active.id AND requested.chat_id = p.id
      AND requested.event->>'type' = 'approval.requested'
      AND NOT EXISTS (SELECT 1 FROM chat_approval_outcomes outcome
        WHERE outcome.run_id = requested.run_id AND outcome.approval_id = requested.event->>'approvalId')
      AND NOT EXISTS (SELECT 1 FROM chat_run_events resolved WHERE resolved.run_id = requested.run_id AND resolved.chat_id = p.id
        AND resolved.event->>'type' = 'approval.resolved' AND resolved.event->>'approvalId' = requested.event->>'approvalId')
    ORDER BY requested.run_seq DESC NULLS LAST, requested.occurred_at DESC, requested.id DESC LIMIT 1
  ) pending_approval ON true
  LEFT JOIN LATERAL (
    SELECT activity.event->>'kind' AS kind FROM chat_run_events activity
    WHERE p.lifecycle = 'active' AND p.collaboration IS NULL
      AND active.status = 'running' AND activity.run_id = active.id AND activity.chat_id = p.id
      AND activity.event->>'type' = 'agent.activity' AND activity.event->>'status' = 'running'
      AND activity.event->>'kind' IN ('command','file_change','web_search')
    ORDER BY activity.run_seq DESC NULLS LAST, activity.occurred_at DESC, activity.id DESC LIMIT 1
  ) live_activity ON true
`;

export function projectNavigationCurrentAction(row: {
  id: string;
  run_id: string | null;
  run_status: string | null;
  lifecycle: string;
  collaboration: unknown;
  live_activity_kind?: "command" | "file_change" | "web_search" | null;
  pending_approval_event?: unknown;
}, owner: ChatOwner, fileCount?: PendingApprovalFileCount): CanonicalChatNavigationAction | undefined {
  const runId = row.run_id;
  if (!runId || row.lifecycle !== "active" || row.collaboration !== null) return undefined;
  switch (row.run_status) {
    case "accepted": return { runId, kind: "starting" };
    case "running": return { runId, kind: row.live_activity_kind ?? "running" };
    case "waiting_for_input": return { runId, kind: "input" };
    case "waiting_for_approval": {
      const event = CanonicalChatRunActivitySchema.safeParse(row.pending_approval_event);
      if (!event.success || event.data.type !== "approval.requested" || event.data.chatId !== row.id || event.data.runId !== runId) return undefined;
      const browser = event.data.browserApproval;
      if (browser && (browser.resolution || Date.parse(browser.expiresAt) <= Date.now())) return undefined;
      const count = browser ? undefined : fileCount?.(owner, { chatId: row.id, runId, approvalId: event.data.approvalId });
      return { runId, kind: "approval", ...(count === undefined ? {} : { fileCount: count }) };
    }
    default: return undefined;
  }
}
