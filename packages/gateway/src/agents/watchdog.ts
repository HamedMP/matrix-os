import type { Kysely } from "kysely";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";
import type { AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import type { InboxService } from "./inbox-service.js";
import type { WaitGraphService } from "./wait-graph.js";

/** LIV-2: "working" with no progress for this long is Stalled. */
export const STALL_AFTER_MS = 10 * 60_000;
export const WATCHDOG_INTERVAL_MS = 5_000;
const MAX_PER_TICK = 200;

export interface Watchdog {
  /** One pass: stalls, cleared stalls, expired waits and deadlocks. */
  tick(): Promise<{ stalled: number; recovered: number; deadlocks: number }>;
  close(): Promise<void>;
}

/**
 * The liveness watchdog (spec 2782 LIV-1..5): every 5 s, a working agent with no
 * progress for 10 min becomes a Stalled item (Nudge · Interrupt · Open), the item
 * clears when it moves again, and the wait graph is swept. Nothing waits forever.
 */
export function startWatchdog(options: {
  db: Kysely<AgentsDatabase>;
  inbox: InboxService;
  waitGraph: WaitGraphService;
  ownerId: string;
  computerId: string | null;
  now?: () => Date;
  intervalMs?: number;
  autostart?: boolean;
  analytics?: AgentsAnalytics;
}): Watchdog {
  const capture = safeAnalytics(options.analytics);
  const { db, inbox, ownerId } = options;
  const now = options.now ?? (() => new Date());
  let running: Promise<unknown> | null = null;
  let stopped = false;

  async function tick() {
    const cutoff = new Date(now().getTime() - STALL_AFTER_MS);
    const stalledRows = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("deleted_at", "is", null)
      .where("state", "=", "live").where("agent_status", "=", "working").where("last_progress_at", "<", cutoff)
      .limit(MAX_PER_TICK).execute();
    let stalled = 0;
    for (const node of stalledRows) {
      const minutes = Math.floor((now().getTime() - (node.last_progress_at as Date).getTime()) / 60_000);
      const item = await inbox.upsert(ownerId, {
        source: "watchdog", sourceRef: `stall:${node.id}`.slice(0, 160), kind: "stalled", title: node.display_name ?? node.name,
        preview: `No progress for ${minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 10) * 10} min`}`, harness: node.harness, computerId: options.computerId,
        target: { kind: "terminal", workspaceId: node.workspace_id, tabId: node.tab_id },
        actions: [{ type: "nudge", label: "Nudge" }, { type: "interrupt", label: "Interrupt" }, { type: "open", label: "Open" }],
      });
      if (item?.revision === 1) {
        stalled += 1;
        capture("agents_watchdog_stall", { harness: node.harness ?? "unknown" });
        await db.transaction().execute((trx) => appendAgentEvent(trx, { ownerId, type: "watchdog.stall", subjectKind: "node", subjectId: node.id, revision: node.revision, payload: { nodeId: node.id, name: node.name }, at: now() }));
      }
    }
    // A stalled agent that moved again (or ended) clears its item.
    const open = await db.selectFrom("agent_inbox_items").select(["source_ref"]).where("owner_id", "=", ownerId).where("source", "=", "watchdog")
      .where("state", "in", ["open", "snoozed"]).where("source_ref", "like", "stall:%").limit(MAX_PER_TICK).execute();
    let recovered = 0;
    for (const item of open) {
      const nodeId = item.source_ref.slice("stall:".length);
      const node = await db.selectFrom("agent_nodes").select(["state", "agent_status", "last_progress_at"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).executeTakeFirst();
      const stillStalled = node && node.state === "live" && node.agent_status === "working" && (node.last_progress_at as Date) < cutoff;
      if (!stillStalled && await inbox.resolveBySource(ownerId, "watchdog", item.source_ref)) recovered += 1;
    }
    const { deadlocks } = await options.waitGraph.sweep(ownerId);
    return { stalled, recovered, deadlocks };
  }

  const timer = options.autostart === false ? null : setInterval(() => {
    if (running || stopped) return;
    running = tick().catch((error: unknown) => {
      console.warn("[agents] watchdog pass failed:", error instanceof Error ? error.name : "unknown_error");
    }).finally(() => { running = null; });
  }, options.intervalMs ?? WATCHDOG_INTERVAL_MS);
  timer?.unref?.();

  return {
    tick,
    async close() {
      stopped = true;
      if (timer) clearInterval(timer);
      await running;
    },
  };
}


