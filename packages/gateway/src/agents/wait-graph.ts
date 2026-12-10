import { createHash, randomUUID } from "node:crypto";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";
import { sql, type Kysely, type Transaction } from "kysely";
import { PREVENTED_WAIT_SOURCE_REF, type RegisterWaitEdgeRequest, type WaitEdge, type WaitGraph } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import { AgentsError } from "./errors.js";
import type { InboxService } from "./inbox-service.js";

/** LIV-3: a lease each poll renews; an expired edge is swept. */
export const WAIT_LEASE_MS = 180_000;
/** The 409 body names at most this many vertices (WaitCycleResponseSchema). */
export const MAX_CYCLE_NAMES = 64;
const SWEEP_PAGE = 200;

/** A long cycle keeps both ends and says how many names the middle held. */
export function boundedCycle(names: readonly string[]): string[] {
  if (names.length <= MAX_CYCLE_NAMES) return [...names];
  const head = MAX_CYCLE_NAMES / 2 - 1;
  const tail = MAX_CYCLE_NAMES - head - 1;
  return [...names.slice(0, head), `… ${names.length - head - tail} more`, ...names.slice(-tail)];
}
/** Spec Resource management: at most 4,096 edges per owner; the DFS visits at most that many nodes. */
export const MAX_WAIT_EDGES = 4_096;

type Vertex = string;
const vertex = (kind: string, id: string): Vertex => `${kind}:${id}`;

/**
 * Finds a path target ⇝ waiter over the stored edges (DFS, at most 4,096 vertices).
 * Returns the vertices of the cycle the new edge would close, or null.
 */
export function findCycle(edges: ReadonlyArray<{ from: Vertex; to: Vertex }>, waiter: Vertex, target: Vertex): Vertex[] | null {
  const out = new Map<Vertex, Vertex[]>();
  for (const edge of edges) {
    const list = out.get(edge.from);
    if (list) list.push(edge.to);
    else out.set(edge.from, [edge.to]);
  }
  return cyclePath(out, waiter, target);
}

function cyclePath(out: ReadonlyMap<Vertex, Vertex[]>, waiter: Vertex, target: Vertex): Vertex[] | null {
  if (waiter === target) return [waiter, target];
  const parent = new Map<Vertex, Vertex | null>([[target, null]]);
  const stack: Vertex[] = [target];
  while (stack.length > 0 && parent.size <= MAX_WAIT_EDGES) {
    const current = stack.pop()!;
    if (current === waiter) {
      const path: Vertex[] = [];
      for (let at: Vertex | null = current; at !== null; at = parent.get(at) ?? null) path.unshift(at);
      return [waiter, ...path];
    }
    for (const next of out.get(current) ?? []) {
      if (parent.has(next)) continue;
      parent.set(next, current);
      stack.push(next);
    }
  }
  return null;
}

/** Sweep and item inspection use the same vertex fingerprint, including for existing inbox items. */
function* liveCycles(edges: readonly WaitEdge[]) {
  const out = new Map<Vertex, Vertex[]>();
  const byPair = new Map<string, WaitEdge>();
  for (const edge of edges) {
    const from = vertex(edge.waiter.kind, edge.waiter.id);
    const to = vertex(edge.target.kind, edge.target.id);
    const targets = out.get(from);
    if (targets) targets.push(to);
    else out.set(from, [to]);
    byPair.set(`${from}|${to}`, edge);
  }
  const seen = new Set<string>();
  for (const first of edges) {
    const path = cyclePath(out, vertex(first.waiter.kind, first.waiter.id), vertex(first.target.kind, first.target.id));
    if (!path) continue;
    const id = createHash("sha256").update([...new Set(path)].sort().join("|")).digest("hex").slice(0, 32);
    if (seen.has(id)) continue;
    seen.add(id);
    const members = [first];
    for (let i = 1; i < path.length - 1; i++) members.push(byPair.get(`${path[i]}|${path[i + 1]}`)!);
    yield { id, edges: members };
  }
}

export interface WaitGraphService {
  /**
   * LIV-4: insert under the owner's wait-graph lock after a cycle check; a cycle is 409 wait_cycle with the names.
   * Every call stores its own edge: two waits on one pair end independently.
   */
  register(ownerId: string, edge: RegisterWaitEdgeRequest): Promise<WaitEdge>;
  /**
   * Extends a live lease under the owner's wait-graph lock. An edge that expired by the time
   * the lock is held is gone (not_found): the graph may have admitted a conflicting wait since.
   */
  renew(ownerId: string, edgeId: string): Promise<void>;
  release(ownerId: string, edgeId: string): Promise<void>;
  get(ownerId: string): Promise<WaitGraph>;
  getCycle(ownerId: string, cycleId: string, timing?: boolean): Promise<WaitGraph>;
  /**
   * Expired edges go; a cycle that formed anyway (status-derived waits, older bundles)
   * becomes one Deadlock item naming it (LIV-4).
   */
  sweep(ownerId: string): Promise<{ expired: number; deadlocks: number }>;
}

export function createWaitGraphService(options: {
  db: Kysely<AgentsDatabase>;
  inbox: InboxService;
  computerId: string | null;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
  analytics?: AgentsAnalytics;
}): WaitGraphService {
  const capture = safeAnalytics(options.analytics);
  const { db, inbox } = options;
  const now = options.now ?? (() => new Date());
  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] wait graph change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  async function lock(trx: Transaction<AgentsDatabase>, ownerId: string): Promise<void> {
    // First lock in the fixed order (LIV-6): wait graph → space → node → approval → inbox item → event sequence.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-agents-waitgraph:${ownerId}`}, 0))`.execute(trx);
  }

  async function liveEdges(trx: Transaction<AgentsDatabase> | Kysely<AgentsDatabase>, ownerId: string) {
    return trx.selectFrom("agent_wait_edges").selectAll().where("owner_id", "=", ownerId).where("lease_expires_at", ">", now())
      .orderBy("id").limit(MAX_WAIT_EDGES).execute();
  }

  function toEdge(row: Awaited<ReturnType<typeof liveEdges>>[number]): WaitEdge {
    return {
      id: row.id, waiter: { kind: row.waiter_kind as WaitEdge["waiter"]["kind"], id: row.waiter_id, name: row.waiter_name },
      target: { kind: row.target_kind as WaitEdge["target"]["kind"], id: row.target_id, name: row.target_name },
      reason: row.reason as WaitEdge["reason"],
      leaseExpiresAt: (row.lease_expires_at instanceof Date ? row.lease_expires_at : new Date(row.lease_expires_at)).toISOString(),
    };
  }

  return {
    async register(ownerId, edge) {
      const result = await db.transaction().execute(async (trx) => {
        await lock(trx, ownerId);
        // Read after the lock: time spent waiting for it must count against every lease.
        const at = now();
        const rows = await liveEdges(trx, ownerId);
        if (rows.length >= MAX_WAIT_EDGES) throw new AgentsError("rate_limited");
        const names = new Map<Vertex, string>();
        for (const row of rows) {
          names.set(vertex(row.waiter_kind, row.waiter_id), row.waiter_name);
          names.set(vertex(row.target_kind, row.target_id), row.target_name);
        }
        const waiter = vertex(edge.waiter.kind, edge.waiter.id);
        const target = vertex(edge.target.kind, edge.target.id);
        names.set(waiter, edge.waiter.name);
        names.set(target, edge.target.name);
        const cycle = waiter === target ? [waiter, waiter] : findCycle(rows.map((row) => ({ from: vertex(row.waiter_kind, row.waiter_id), to: vertex(row.target_kind, row.target_id) })), waiter, target);
        if (cycle) {
          // Finish the graph transaction without inserting the edge. Reporting the rejection cannot admit it.
          capture("agents_wait_cycle", { length: Math.max(1, cycle.length - 1) });
          return new AgentsError("wait_cycle", { cycle: boundedCycle(cycle.map((entry) => names.get(entry) ?? "agent")) });
        }
        const row = await trx.insertInto("agent_wait_edges").values({
          id: randomUUID(), owner_id: ownerId, waiter_kind: edge.waiter.kind, waiter_id: edge.waiter.id, waiter_name: edge.waiter.name,
          target_kind: edge.target.kind, target_id: edge.target.id, target_name: edge.target.name, reason: edge.reason,
          lease_expires_at: new Date(at.getTime() + WAIT_LEASE_MS), created_at: at,
        }).returningAll().executeTakeFirstOrThrow();
        return toEdge(row);
      });
      if (result instanceof AgentsError) {
        try {
          await inbox.upsert(ownerId, {
            source: "watchdog", sourceRef: PREVENTED_WAIT_SOURCE_REF, kind: "info", title: "Wait blocked · 409 wait_cycle",
            preview: `${edge.waiter.name} → ${edge.target.name} rejected before the new wait began.`,
            computerId: options.computerId, target: { kind: "none" }, actions: [{ type: "dismiss", label: "Dismiss" }],
          });
        } catch (error: unknown) {
          console.warn("[agents] prevented wait could not be reported:", error instanceof Error ? error.name : "unknown_error");
        }
        throw result;
      }
      return result;
    },

    async renew(ownerId, edgeId) {
      const renewed = await db.transaction().execute(async (trx) => {
        // Serialized with `register`, and the clock is read once the lock is held: a renewal
        // delayed past expiry finds its edge expired, whatever was admitted meanwhile.
        await lock(trx, ownerId);
        const at = now();
        return trx.updateTable("agent_wait_edges").set({ lease_expires_at: new Date(at.getTime() + WAIT_LEASE_MS) })
          .where("owner_id", "=", ownerId).where("id", "=", edgeId).where("lease_expires_at", ">", at).returning("id").executeTakeFirst();
      });
      if (!renewed) throw new AgentsError("not_found");
    },

    async release(ownerId, edgeId) {
      await db.deleteFrom("agent_wait_edges").where("owner_id", "=", ownerId).where("id", "=", edgeId).execute();
    },

    async get(ownerId) {
      const rows = await liveEdges(db, ownerId);
      return { edges: rows.map(toEdge) };
    },

    async getCycle(ownerId, cycleId, timing = false) {
      const rows = await liveEdges(db, ownerId);
      const edges = timing ? rows.map(row => ({ ...toEdge(row), startedAt: new Date(row.created_at).toISOString() })) : rows.map(toEdge);
      for (const cycle of liveCycles(edges)) {
        if (cycle.id === cycleId) return { edges: cycle.edges };
      }
      return { edges: [] };
    },

    async sweep(ownerId) {
      const expired = (await db.deleteFrom("agent_wait_edges").where("owner_id", "=", ownerId).where("lease_expires_at", "<=", now())
        .returning("id").execute()).length;
      const rows = await liveEdges(db, ownerId);
      let deadlocks = 0;
      const seen = new Set<string>();
      for (const cycle of liveCycles(rows.map(toEdge))) {
        const key = cycle.id;
        seen.add(key);
        const first = cycle.edges[0]!;
        const named = [first.waiter.name, ...cycle.edges.map(edge => edge.target.name)];
        // The item and its event commit together; a failed event leaves no item, so the next sweep retries.
        const item = await db.transaction().execute(async (trx) => {
          const upserted = await inbox.upsertIn(trx, ownerId, {
            source: "watchdog", sourceRef: `deadlock:${key}`, kind: "deadlock", title: "Agents are waiting on each other",
            preview: named.join(" → ").slice(0, 180), computerId: options.computerId, target: { kind: "none" },
            actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }],
          });
          if (upserted) await appendAgentEvent(trx, { ownerId, type: "waitgraph.cycle", subjectKind: "wait_edge", subjectId: first.id, revision: 0, payload: { cycle: boundedCycle(named) }, at: now() });
          return upserted;
        });
        if (item) deadlocks += 1;
      }
      // A warning whose cycle ended (a wait released or its lease ran out) clears.
      let cleared = 0;
      for (let after = "deadlock:", pages = 0; pages < 50; pages += 1) {
        const open = await db.selectFrom("agent_inbox_items").select("source_ref").where("owner_id", "=", ownerId).where("source", "=", "watchdog")
          .where("state", "in", ["open", "snoozed"]).where("source_ref", "like", "deadlock:%").where("source_ref", ">", after)
          .orderBy("source_ref").limit(SWEEP_PAGE).execute();
        for (const item of open) {
          if (!seen.has(item.source_ref.slice("deadlock:".length)) && await inbox.resolveBySource(ownerId, "watchdog", item.source_ref)) cleared += 1;
        }
        if (open.length < SWEEP_PAGE) break;
        after = open.at(-1)!.source_ref;
      }
      if (expired > 0 || deadlocks > 0 || cleared > 0) changed(ownerId);
      return { expired, deadlocks };
    },
  };
}
