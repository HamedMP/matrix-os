import { readStallDetail, STALL_AFTER_MS, stallSourceRef } from "./stall-detail.js";
import type { ActivityInboxItem, StallDetail } from "@matrix-os/contracts/agents-orchestration";
import { createHash } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";
import type { AgentNodesTable, AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import type { InboxService } from "./inbox-service.js";
import type { TabRef } from "./spawn-service.js";
import type { WaitGraphService } from "./wait-graph.js";

const STALL_REPING_MS = 30 * 60_000;

export { STALL_AFTER_MS, stallSourceRef } from "./stall-detail.js";
export const WATCHDOG_INTERVAL_MS = 5_000;
/** LIV-1: how often a working agent's screen and hook report are sampled for progress. */
export const PROGRESS_SAMPLE_MS = 60_000;
const PAGE = 200;
/** A pass visits at most this many pages per scan (10,000 rows). */
const MAX_PAGES = 50;
/** One sample per node a scan can reach: a stall needs two samples of the same node, so none may drop out between them. */
const MAX_SAMPLES = PAGE * MAX_PAGES;

/**
 * What the terminal runtime knows about a tab right now (LIV-1): its visible screen and
 * the time of its latest status report (hooks included). Null when it cannot say.
 */
export type ProgressProbe = (ref: TabRef, expectedIncarnation?: string) => Promise<{ screen?: string; reportedAt?: string; cwd?: string } | null>;

export interface Watchdog {
  detail(item: ActivityInboxItem, query?: { includeCwd: boolean }): Promise<StallDetail>;
  /** One pass: stalls, cleared stalls, expired waits and deadlocks. */
  tick(): Promise<{ stalled: number; recovered: number; deadlocks: number }>;
  close(): Promise<void>;
}

/**
 * The liveness watchdog (spec 2782 LIV-1..5): every 5 s, a working agent with no
 * progress for 10 min becomes a Stalled item (Nudge · Interrupt · Open), the item
 * clears when it moves again, and the wait graph is swept. Nothing waits forever.
 * Progress is a status change, a changed screen or a newer hook report. With a progress
 * probe, an agent is reported only once its screen was read and found unchanged; while
 * the screen cannot be read its state is unknown, and it is not reported.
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
  // The latest probe per node: the screen's hash (null while no screen was ever read), when it
  // was probed, and `unchanged` only when this probe read the screen and it equals the one
  // before. Bounded: the least recently probed drop out.
  const samples = new Map<string, { hash: string | null; at: number; unchanged: boolean }>();
  // The last node the sampler probed. The next pass starts after it, so a pass that spends its
  // whole budget (slow or failing probes) never starves the nodes behind it.
  let probeCursor = "";

  function remember(nodeId: string, sample: { hash: string | null; at: number; unchanged: boolean }): void {
    samples.delete(nodeId);
    samples.set(nodeId, sample);
    while (samples.size > MAX_SAMPLES) {
      const oldest = samples.keys().next().value;
      if (oldest === undefined) break;
      samples.delete(oldest);
    }
  }

  /** Working nodes with `after < id <= upTo` (optionally only those quiet since `before`), a page at a time. */
  async function* workingNodes(before?: Date, after = "", upTo?: string): AsyncGenerator<Selectable<AgentNodesTable>> {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let query = db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("deleted_at", "is", null)
        .where("state", "=", "live").where("agent_status", "=", "working").where("id", ">", after);
      if (before) query = query.where("last_progress_at", "<", before);
      if (upTo !== undefined) query = query.where("id", "<=", upTo);
      const rows = await query.orderBy("id").limit(PAGE).execute();
      yield* rows;
      if (rows.length < PAGE) return;
      after = rows.at(-1)!.id;
    }
  }

  /** Every working node once, starting after the probe cursor and wrapping round to it. */
  async function* workingNodesFromCursor(): AsyncGenerator<Selectable<AgentNodesTable>> {
    const start = probeCursor;
    yield* workingNodes(undefined, start);
    if (start) yield* workingNodes(undefined, "", start);
  }

  /** Samples due nodes; a changed screen or a newer report moves `last_progress_at`. */
  async function sampleProgress(at: Date): Promise<void> {
    const probe = options.progressProbe;
    if (!probe) return;
    let probed = 0;
    for await (const node of workingNodesFromCursor()) {
      const previous = samples.get(node.id);
      if (previous && at.getTime() - previous.at < PROGRESS_SAMPLE_MS) continue;
      if (probed >= PAGE) return;
      probed += 1;
      probeCursor = node.id;
      // Progress that could not be read is recorded as such: it is neither movement nor a stall.
      const unread = { hash: previous?.hash ?? null, at: at.getTime(), unchanged: false };
      let facts: Awaited<ReturnType<ProgressProbe>>;
      try {
        facts = await probe({ workspaceId: node.workspace_id, tabId: node.tab_id });
      } catch (error: unknown) {
        console.warn("[agents] progress probe failed:", error instanceof Error ? error.name : "unknown_error");
        remember(node.id, unread);
        continue;
      }
      if (!facts) {
        remember(node.id, unread);
        continue;
      }
      const last = (node.last_progress_at as Date).getTime();
      let progressAt = 0;
      const reported = facts.reportedAt ? Date.parse(facts.reportedAt) : Number.NaN;
      if (Number.isFinite(reported) && reported > last) progressAt = Math.min(reported, at.getTime());
      if (facts.screen === undefined) {
        remember(node.id, unread);
      } else {
        const hash = createHash("sha256").update(facts.screen).digest("hex");
        const seen = previous?.hash ?? null;
        const moved = seen !== null && seen !== hash;
        if (moved) progressAt = at.getTime();
        remember(node.id, { hash, at: at.getTime(), unchanged: seen !== null && !moved });
      }
      if (progressAt > last) {
        await db.updateTable("agent_nodes").set({ last_progress_at: new Date(progressAt) }).where("owner_id", "=", ownerId).where("id", "=", node.id)
          .where("state", "=", "live").where("last_progress_at", "<", new Date(progressAt)).execute();
      }
    }
    // The whole ring was visited within the budget.
    probeCursor = "";
  }

  /** The Stalled item and, for a new stall, its event: one transaction, so neither exists alone. */
  async function report(node: Selectable<AgentNodesTable>, at: Date): Promise<{ changed: boolean; episode: boolean }> {
    const sourceRef = stallSourceRef(node.id);
    const lastProgressAt = (node.last_progress_at as Date).getTime();
    const minutes = Math.floor((at.getTime() - lastProgressAt) / 60_000);
    // An episode starts when verified progress stops, even if a watchdog pass discovers it later.
    const nextRepingAt = new Date(lastProgressAt + STALL_REPING_MS);
    return db.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom("agent_inbox_items").select("state").where("owner_id", "=", ownerId).where("source", "=", "watchdog")
        .where("source_ref", "=", sourceRef).executeTakeFirst();
      const item = await inbox.upsertIn(trx, ownerId, {
        source: "watchdog", sourceRef, kind: "stalled", title: node.display_name ?? node.name,
        preview: `No progress for ${minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 10) * 10} min`}`, harness: node.harness, computerId: options.computerId,
        target: { kind: "terminal", workspaceId: node.workspace_id, tabId: node.tab_id },
        actions: [{ type: "nudge", label: "Nudge" }, { type: "interrupt", label: "Interrupt" }, { type: "open", label: "Open" }],
      }, nextRepingAt);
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
      if (options.progressProbe) {
        // Quiet by its timestamp is not yet a stall (LIV-1): only a screen read within the stall
        // window and equal to the one before confirms it. A node not probed lately, a failed
        // probe, no screen, or a screen seen once is unknown; an item it already has stays open.
        const sample = samples.get(node.id);
        if (!sample?.unchanged || at.getTime() - sample.at > STALL_AFTER_MS) continue;
      }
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
    detail: (item, query) => readStallDetail({ db, ownerId, now, samples, probe: options.progressProbe, includeCwd: query?.includeCwd }, item),
    async close() {
      stopped = true;
      if (timer) clearInterval(timer);
      await running;
      samples.clear();
    },
  };
}
