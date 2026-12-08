import { createHash } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";
import type { AgentNodesTable, AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import type { InboxService } from "./inbox-service.js";
import type { TabRef } from "./spawn-service.js";
import type { WaitGraphService } from "./wait-graph.js";

/** LIV-2: "working" with no progress for this long is Stalled. */
export const STALL_AFTER_MS = 10 * 60_000;
export const WATCHDOG_INTERVAL_MS = 5_000;
/** LIV-1: how often a working agent's screen and hook report are sampled for progress. */
export const PROGRESS_SAMPLE_MS = 60_000;
const PAGE = 200;
/** A pass visits at most this many pages per scan (10,000 rows). */
const MAX_PAGES = 50;
const MAX_SAMPLES = 1_024;
const SOURCE_REF_MAX = 160;

/**
 * What the terminal runtime knows about a tab right now (LIV-1): its visible screen and
 * the time of its latest status report (hooks included). Null when it cannot say.
 */
export type ProgressProbe = (ref: TabRef) => Promise<{ screen?: string; reportedAt?: string } | null>;

export interface Watchdog {
  /** One pass: stalls, cleared stalls, expired waits and deadlocks. */
  tick(): Promise<{ stalled: number; recovered: number; deadlocks: number }>;
  close(): Promise<void>;
}

/** One inbox item per node: a long id is hashed, never cut (a cut id collides and cannot be read back). */
export function stallSourceRef(nodeId: string): string {
  const ref = `stall:${nodeId}`;
  return ref.length <= SOURCE_REF_MAX ? ref : `stall:h:${createHash("sha256").update(nodeId).digest("hex").slice(0, 32)}`;
}

/**
 * The liveness watchdog (spec 2782 LIV-1..5): every 5 s, a working agent with no
 * progress for 10 min becomes a Stalled item (Nudge · Interrupt · Open), the item
 * clears when it moves again, and the wait graph is swept. Nothing waits forever.
 * Progress is a status change, a changed screen or a newer hook report.
 */
export function startWatchdog(options: {
  db: Kysely<AgentsDatabase>;
  inbox: InboxService;
  waitGraph: WaitGraphService;
  ownerId: string;
  computerId: string | null;
  progressProbe?: ProgressProbe;
  onChange?: (ownerId: string) => void;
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
  // Last screen seen per node, hashed. Bounded: the least recently sampled drop out.
  const samples = new Map<string, { hash: string; at: number; unchanged: boolean }>();

  /** Working nodes (optionally only those quiet since `before`), every one of them, a page at a time. */
  async function* workingNodes(before?: Date): AsyncGenerator<Selectable<AgentNodesTable>> {
    let after = "";
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let query = db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("deleted_at", "is", null)
        .where("state", "=", "live").where("agent_status", "=", "working").where("id", ">", after);
      if (before) query = query.where("last_progress_at", "<", before);
      const rows = await query.orderBy("id").limit(PAGE).execute();
      yield* rows;
      if (rows.length < PAGE) return;
      after = rows.at(-1)!.id;
    }
  }

  /** Samples due nodes; a changed screen or a newer report moves `last_progress_at`. */
  async function sampleProgress(at: Date): Promise<void> {
    const probe = options.progressProbe;
    if (!probe) return;
    let probed = 0;
    for await (const node of workingNodes()) {
      const previous = samples.get(node.id);
      if (previous && at.getTime() - previous.at < PROGRESS_SAMPLE_MS) continue;
      if (probed >= PAGE) break;
      probed += 1;
      let facts: Awaited<ReturnType<ProgressProbe>>;
      try {
        facts = await probe({ workspaceId: node.workspace_id, tabId: node.tab_id });
      } catch (error: unknown) {
        console.warn("[agents] progress probe failed:", error instanceof Error ? error.name : "unknown_error");
        continue;
      }
      if (!facts) continue;
      const last = (node.last_progress_at as Date).getTime();
      let progressAt = 0;
      const reported = facts.reportedAt ? Date.parse(facts.reportedAt) : Number.NaN;
      if (Number.isFinite(reported) && reported > last) progressAt = Math.min(reported, at.getTime());
      if (facts.screen !== undefined) {
        const hash = createHash("sha256").update(facts.screen).digest("hex");
        const moved = previous !== undefined && previous.hash !== hash;
        if (moved) progressAt = at.getTime();
        samples.delete(node.id);
        samples.set(node.id, { hash, at: at.getTime(), unchanged: previous !== undefined && !moved });
        while (samples.size > MAX_SAMPLES) {
          const oldest = samples.keys().next().value;
          if (oldest === undefined) break;
          samples.delete(oldest);
        }
      }
      if (progressAt > last) {
        await db.updateTable("agent_nodes").set({ last_progress_at: new Date(progressAt) }).where("owner_id", "=", ownerId).where("id", "=", node.id)
          .where("state", "=", "live").where("last_progress_at", "<", new Date(progressAt)).execute();
      }
    }
  }

  /** The Stalled item and, for a new stall, its event: one transaction, so neither exists alone. */
  async function report(node: Selectable<AgentNodesTable>, at: Date): Promise<{ changed: boolean; episode: boolean }> {
    const sourceRef = stallSourceRef(node.id);
    const minutes = Math.floor((at.getTime() - (node.last_progress_at as Date).getTime()) / 60_000);
    return db.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom("agent_inbox_items").select("state").where("owner_id", "=", ownerId).where("source", "=", "watchdog")
        .where("source_ref", "=", sourceRef).executeTakeFirst();
      const item = await inbox.upsertIn(trx, ownerId, {
        source: "watchdog", sourceRef, kind: "stalled", title: node.display_name ?? node.name,
        preview: `No progress for ${minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 10) * 10} min`}`, harness: node.harness, computerId: options.computerId,
        target: { kind: "terminal", workspaceId: node.workspace_id, tabId: node.tab_id },
        actions: [{ type: "nudge", label: "Nudge" }, { type: "interrupt", label: "Interrupt" }, { type: "open", label: "Open" }],
      });
      // A stall episode starts with a new item or one that had cleared; a longer stall only updates its item.
      const episode = item !== null && (!existing || existing.state === "resolved" || existing.state === "expired");
      if (episode) await appendAgentEvent(trx, { ownerId, type: "watchdog.stall", subjectKind: "node", subjectId: node.id, revision: node.revision, payload: { nodeId: node.id, name: node.name }, at });
      return { changed: item !== null, episode };
    });
  }

  async function tick() {
    const at = now();
    await sampleProgress(at);
    const cutoff = new Date(at.getTime() - STALL_AFTER_MS);
    let stalled = 0;
    let changed = false;
    const stalledRefs = new Set<string>();
    for await (const node of workingNodes(cutoff)) {
      stalledRefs.add(stallSourceRef(node.id));
      // A screen seen only once says nothing yet (after a restart): wait for the next sample.
      const sample = samples.get(node.id);
      if (sample && !sample.unchanged) continue;
      try {
        const outcome = await report(node, at);
        changed ||= outcome.changed;
        if (outcome.episode) {
          stalled += 1;
          capture("agents_watchdog_stall", { harness: node.harness ?? "unknown" });
        }
      } catch (error: unknown) {
        // One agent's failed write must not hide the others; the next pass retries it.
        console.warn("[agents] stall report failed:", error instanceof Error ? error.name : "unknown_error");
      }
    }
    // A stalled agent that moved again (or ended) clears its item. Skipped when the scan
    // above hit its page limit: an agent it did not reach may still be stalled.
    const complete = stalledRefs.size < PAGE * MAX_PAGES;
    let recovered = 0;
    for (let after = "stall:", page = 0; complete && page < MAX_PAGES; page += 1) {
      const open = await db.selectFrom("agent_inbox_items").select(["source_ref"]).where("owner_id", "=", ownerId).where("source", "=", "watchdog")
        .where("state", "in", ["open", "snoozed"]).where("source_ref", "like", "stall:%").where("source_ref", ">", after)
        .orderBy("source_ref").limit(PAGE).execute();
      for (const item of open) {
        if (!stalledRefs.has(item.source_ref) && await inbox.resolveBySource(ownerId, "watchdog", item.source_ref)) recovered += 1;
      }
      if (open.length < PAGE) break;
      after = open.at(-1)!.source_ref;
    }
    if (changed) {
      try {
        options.onChange?.(ownerId);
      } catch (error: unknown) {
        console.warn("[agents] watchdog change listener failed:", error instanceof Error ? error.name : "unknown_error");
      }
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
      samples.clear();
    },
  };
}
