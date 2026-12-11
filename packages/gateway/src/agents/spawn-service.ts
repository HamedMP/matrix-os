import { sql, type Kysely, type Selectable } from "kysely";
import {
  AgentNodeSchema, MAX_NODE_CHILDREN, MAX_SPAWN_DEPTH, spawnedNodeId, type AgentNode, type SpawnHarness, type SpawnRequest, type SpawnResponse,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentNodesTable, AgentsDatabase } from "./database.js";
import { AGENT_EVENT_PAYLOAD_MAX_BYTES, appendAgentEvent } from "./events.js";
import { AgentsError } from "./errors.js";
import { createRateLimiter, type RateLimiter } from "./rate-limit.js";
import { resolveWithinHome } from "../path-security.js";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";
import type { InboxService } from "./inbox-service.js";
import { terminalAgentsError } from "./terminal-errors.js";
import type { TerminalSpawnLineage } from "../terminal-agent/agents.js";
import { insertTerminalLineageNode } from "./terminal-lineage.js";

type Row = Selectable<AgentNodesTable>;
export interface TabRef { workspaceId: string; tabId: string }
type SpawnCallerTab = TabRef & { incarnation?: string | null };

/** The launcher reports the pool member used for this tab incarnation. */
export interface SpawnStarted {
  ref: TabRef;
  tab: { incarnation?: string; name: string };
  poolMemberId?: string | null;
}

/** The terminal runtime's agent launcher (terminal-agent `agents.run`), narrowed. */
export interface SpawnRunner {
  run(input: {
    projectId?: string; name: string; cwd: string; argv?: string[]; template?: string; task?: string;
    parent?: TabRef; noParent?: boolean; outliveParent?: boolean; labels?: Record<string, string>;
    /** The spawn's clientRequestId, kept on the tab so `findLaunch` can find it after a restart. */
    requestId?: string;
    worktreePrepared?: true;
    onStarted?: (started: SpawnStarted) => void;
  }): Promise<{ ref: TabRef; firstMessage?: { sent: boolean } }>;
  /** Ends exactly the tab a launch made (that incarnation) when its node could not be saved. */
  discard?(ref: TabRef, incarnation?: string): Promise<void>;
  /** The running tab an earlier launch for this request id left behind, if any. */
  findLaunch?(requestId: string): Promise<{ ref: TabRef; incarnation?: string } | null>;
}

const HARNESS_ARGV: Record<Exclude<SpawnHarness, "shell">, string[]> = {
  claude: ["claude"], codex: ["codex"], opencode: ["opencode"], pi: ["pi"], agy: ["agy"], hermes: ["hermes"],
};
/** Per parent 10/min (burst 20); per owner 60/min (spec Resource management). */
const PARENT_RATE = { perMinute: 10, burst: 20 };
const OWNER_RATE = { perMinute: 60, burst: 60 };
/** Bound requests waiting on the database before they reach the per-owner and parent limiters. */
const MAX_IN_FLIGHT_SPAWNS = 60;
/** Later node events add a status line and a display name to the same payload. */
const NODE_EVENT_HEADROOM_BYTES = 1_024;
const RECONCILE_MAX = 200;
export const TASK_NOT_DELIVERED = "First task was not delivered";

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function nodeFromRow(row: Row): AgentNode {
  return AgentNodeSchema.parse({
    id: row.id, computerId: row.computer_id, workspaceId: row.workspace_id, tabId: row.tab_id,
    parentNodeId: row.parent_node_id, spaceId: row.space_id, name: row.display_name ?? row.name,
    labels: typeof row.labels === "string" ? JSON.parse(row.labels) : row.labels, harness: row.harness, template: row.template,
    placement: row.placement, focus: row.focus, lifetime: row.lifetime, state: row.state, createdBy: row.created_by,
    depth: row.depth, exitCode: row.exit_code, revision: row.revision,
    agentStatus: row.agent_status ?? null, statusMessage: row.status_message ?? null,
    pinned: row.pinned, archived: row.archived_at !== null || row.deleted_at !== null,
    createdAt: iso(row.created_at as Date)!, lastProgressAt: iso(row.last_progress_at as Date)!,
  });
}

export interface SpawnService {
  /** SPN-1: idempotent on clientRequestId; answers once the tab exists, the first task follows in the background. */
  spawn(ownerId: string, input: SpawnRequest, initiator: { kind: "user"; worktreePrepared?: true } | { kind: "agent"; tab: SpawnCallerTab }): Promise<SpawnResponse>;
  get(ownerId: string, nodeId: string): Promise<AgentNode>;
  children(ownerId: string, nodeId: string, tree: boolean): Promise<AgentNode[]>;
  /** The node for a terminal tab, if one was spawned or adopted there. */
  forTab(ownerId: string, tab: TabRef): Promise<AgentNode | null>;
  /** Record an actual parent and child observed by the admitted terminal launcher. */
  recordTerminalLineage(ownerId: string, lineage: TerminalSpawnLineage, signal: AbortSignal): Promise<void>;
  /** After a restart: ends terminals of spawns that never got a node and frees their request ids. */
  reconcile(ownerId: string): Promise<number>;
  close(): Promise<void>;
}

export function createSpawnService(options: {
  db: Kysely<AgentsDatabase>;
  runner: SpawnRunner;
  homePath: string;
  computerId: string | null;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
  analytics?: AgentsAnalytics;
  limiter?: RateLimiter;
  /** Shows a first task that never arrived; without it only the node carries the failure. */
  inbox?: Pick<InboxService, "upsertIn">;
}): SpawnService {
  const capture = safeAnalytics(options.analytics);
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const limiter = options.limiter ?? createRateLimiter(() => now().getTime());
  const background = new Set<Promise<unknown>>();
  // Spawns this process is launching right now; an entry lives only for the length of its request.
  const inFlight = new Set<string>();
  const logName = (error: unknown) => (error instanceof Error ? error.name : "unknown_error");
  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] spawn change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  async function latestForTab(ownerId: string, tab: SpawnCallerTab, executor = db): Promise<Row | undefined> {
    let query = executor.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("workspace_id", "=", tab.workspaceId)
      .where("tab_id", "=", tab.tabId).where("deleted_at", "is", null);
    if (tab.incarnation) query = query.where("incarnation", "=", tab.incarnation);
    return query.orderBy("created_at", "desc").limit(1).executeTakeFirst();
  }

  function emitSpawn(trx: Parameters<typeof appendAgentEvent>[0], ownerId: string, node: Row, at: Date) {
    return appendAgentEvent(trx, {
      ownerId, type: "node.spawned", subjectKind: "node", subjectId: node.id, revision: node.revision,
      payload: { node: nodeFromRow(node) }, at,
    });
  }

  /** A pane that was not spawned through here (a person opened it) becomes a depth-0 node when it spawns. */
  async function adopt(ownerId: string, tab: SpawnCallerTab): Promise<Row> {
    const existing = await latestForTab(ownerId, tab);
    if (existing) return existing;
    const at = now();
    const incarnation = tab.incarnation ?? "adopted";
    const created = await db.transaction().execute(async (trx) => {
      const inserted = await insertTerminalLineageNode(trx, {
        ownerId, computerId: options.computerId, at, createdBy: "user",
        endpoint: { ref: tab, incarnation, name: "Terminal", harness: null },
      });
      if (inserted) await emitSpawn(trx, ownerId, inserted, at);
      return inserted;
    });
    if (created) {
      changed(ownerId);
      return created;
    }
    const adopted = await latestForTab(ownerId, { ...tab, incarnation });
    if (!adopted) throw new AgentsError("conflict");
    return adopted;
  }

  async function release(ownerId: string, clientRequestId: string): Promise<void> {
    await db.deleteFrom("agent_spawn_requests").where("owner_id", "=", ownerId).where("client_request_id", "=", clientRequestId)
      .where("node_id", "is", null).execute();
  }

  /** Ends the terminal an earlier, interrupted launch for this request left running. Throws when it could not. */
  async function endEarlierLaunch(clientRequestId: string): Promise<void> {
    const orphan = await options.runner.findLaunch?.(clientRequestId);
    if (!orphan) return;
    if (!options.runner.discard) throw new AgentsError("unavailable");
    await options.runner.discard(orphan.ref, orphan.incarnation);
  }

  /** Checked before anything starts: a `node.spawned` event that cannot be written would strand a running tab. */
  function assertNodeEventFits(input: SpawnRequest): void {
    const longest = "x".repeat(400);
    const probe = {
      node: {
        id: longest, computerId: options.computerId, workspaceId: "x".repeat(128), tabId: "x".repeat(128), parentNodeId: longest,
        spaceId: input.spaceId ?? null, name: input.name, labels: input.labels ?? {}, harness: input.harness ?? null, template: input.template ?? null,
        placement: input.target, focus: false, lifetime: input.lifetime, state: "starting", createdBy: "agent", depth: MAX_SPAWN_DEPTH, exitCode: null,
        revision: 1, agentStatus: null, statusMessage: null, pinned: false, archived: false, createdAt: now().toISOString(), lastProgressAt: now().toISOString(),
      },
    };
    if (Buffer.byteLength(JSON.stringify(probe), "utf8") + NODE_EVENT_HEADROOM_BYTES > AGENT_EVENT_PAYLOAD_MAX_BYTES) throw new AgentsError("invalid_request");
  }

  /** The agent runs but never got its task: say so on the node and in the inbox. */
  async function taskNotDelivered(ownerId: string, nodeId: string): Promise<void> {
    const at = now();
    const row = await db.transaction().execute(async (trx) => {
      const updated = await trx.updateTable("agent_nodes").set({ agent_status: "error", status_message: TASK_NOT_DELIVERED, revision: sql<number>`revision + 1` })
        .where("owner_id", "=", ownerId).where("id", "=", nodeId).where("state", "in", ["starting", "live"]).where("deleted_at", "is", null)
        .returningAll().executeTakeFirst();
      if (!updated) return null;
      await options.inbox?.upsertIn(trx, ownerId, {
        source: "spawn", sourceRef: `task:${updated.workspace_id}:${updated.tab_id}`.slice(0, 160), kind: "failed",
        title: (updated.display_name ?? updated.name).slice(0, 80), preview: `${TASK_NOT_DELIVERED}. Open the pane and send it again.`,
        harness: updated.harness, computerId: options.computerId,
        target: { kind: "terminal", workspaceId: updated.workspace_id, tabId: updated.tab_id },
        actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }],
      });
      await appendAgentEvent(trx, { ownerId, type: "node.status", subjectKind: "node", subjectId: nodeId, revision: updated.revision, payload: { node: nodeFromRow(updated) }, nodeLastReplyAt: updated.last_reply_at, at });
      return updated;
    });
    if (row) changed(ownerId);
  }

  return {
    async recordTerminalLineage(ownerId, lineage, signal) {
      signal.throwIfAborted();
      const at = now();
      const wrote = await db.transaction().execute(async (trx) => {
        signal.throwIfAborted();
        await sql`SET LOCAL statement_timeout = '2s'`.execute(trx);
        const base = { ownerId, computerId: options.computerId, at };
        const freshParent = await insertTerminalLineageNode(trx, { ...base, endpoint: lineage.parent, createdBy: "user" });
        const parent = freshParent ?? await latestForTab(ownerId, { ...lineage.parent.ref, incarnation: lineage.parent.incarnation }, trx);
        if (!parent || parent.depth >= MAX_SPAWN_DEPTH) return false;
        const child = await insertTerminalLineageNode(trx, {
          ...base, endpoint: lineage.child, parent, createdBy: lineage.createdBy, outliveParent: lineage.outliveParent,
        });
        signal.throwIfAborted();
        if (freshParent) await emitSpawn(trx, ownerId, freshParent, at);
        if (child) await emitSpawn(trx, ownerId, child, at);
        signal.throwIfAborted();
        return Boolean(freshParent || child);
      });
      if (wrote) changed(ownerId);
    },

    async spawn(ownerId, input, initiator) {
      if (input.target === "computer" || (input.computerId && input.computerId !== options.computerId)) {
        // XC-3: another computer needs the computerLink adapter (Stack C).
        throw new AgentsError("unavailable");
      }
      const flight = `${ownerId}:${input.clientRequestId}`;
      // The same request is still launching here: never a second launch.
      if (inFlight.has(flight)) throw new AgentsError("conflict");
      if (inFlight.size >= MAX_IN_FLIGHT_SPAWNS) throw new AgentsError("rate_limited");
      inFlight.add(flight);
      // A claim is freed on failure unless a terminal may still run for it; then the next retry ends that terminal first.
      let keepClaim = false;
      let claimHeld = false;
      try {
        // Idempotency first: a retry returns the node it already made.
        const claimed = await db.insertInto("agent_spawn_requests").values({
          owner_id: ownerId, client_request_id: input.clientRequestId, node_id: null, created_at: now(),
        }).onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).returning("node_id").executeTakeFirst();
        if (!claimed) {
          const prior = await db.selectFrom("agent_spawn_requests").select(["node_id", "created_at"]).where("owner_id", "=", ownerId)
            .where("client_request_id", "=", input.clientRequestId).executeTakeFirst();
          if (!prior) throw new AgentsError("conflict");
          if (prior.node_id) return { node: await this.get(ownerId, prior.node_id), replayed: true };
          // A claim without a node that nothing here is launching was left by an interrupted spawn
          // (a gateway exit): end the terminal it may have started, then take the claim over.
          keepClaim = true;
          await endEarlierLaunch(input.clientRequestId);
          const taken = await db.updateTable("agent_spawn_requests").set({ created_at: now() }).where("owner_id", "=", ownerId)
            .where("client_request_id", "=", input.clientRequestId).where("node_id", "is", null).where("created_at", "=", prior.created_at)
            .returning("client_request_id").executeTakeFirst();
          if (!taken) throw new AgentsError("conflict");
          keepClaim = false;
        }
        claimHeld = true;
        let parent: Row | undefined;
        if (input.parentNodeId) {
          parent = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("id", "=", input.parentNodeId)
            .where("deleted_at", "is", null).executeTakeFirst();
          if (!parent) throw new AgentsError("not_found");
        } else if (initiator.kind === "agent") {
          parent = await adopt(ownerId, initiator.tab);
        }
        const depth = parent ? parent.depth + 1 : 0;
        // A fork loop stops at depth 4.
        if (depth > MAX_SPAWN_DEPTH) throw new AgentsError("too_deep");
        // Everything that can refuse the node is checked before a terminal starts.
        assertNodeEventFits(input);
        if (input.spaceId) {
          const space = await db.selectFrom("agent_spaces").select("id").where("owner_id", "=", ownerId).where("id", "=", input.spaceId)
            .where("archived_at", "is", null).executeTakeFirst();
          if (!space) throw new AgentsError("not_found");
        }
        const limits = [{ key: `owner:${ownerId}`, ...OWNER_RATE }, ...(parent ? [{ key: `parent:${parent.id}`, ...PARENT_RATE }] : [])];
        if (!limiter.take(limits)) throw new AgentsError("rate_limited");
        const cwd = resolveWithinHome(options.homePath, input.cwd ?? ".");
        if (!cwd) throw new AgentsError("invalid_request");

        let started: SpawnStarted | null = null;
        let resolveStarted!: () => void;
        const startedSignal = new Promise<void>((resolve) => { resolveStarted = resolve; });
        const running = options.runner.run({
          ...(input.projectId ? { projectId: input.projectId } : {}),
          name: input.name, cwd,
          ...(input.harness && input.harness !== "shell" ? { argv: HARNESS_ARGV[input.harness] } : {}),
          ...(input.template ? { template: input.template } : {}),
          ...(input.task ? { task: input.task } : {}),
          ...(parent ? { parent: { workspaceId: parent.workspace_id, tabId: parent.tab_id } } : { noParent: true }),
          outliveParent: input.lifetime === "outlive",
          ...(input.labels ? { labels: input.labels } : {}),
          requestId: input.clientRequestId,
          ...(initiator.kind === "user" && initiator.worktreePrepared ? { worktreePrepared: true as const } : {}),
          onStarted: (value) => { started = value; resolveStarted(); },
        });
        await Promise.race([startedSignal, running]);
        const start = started as SpawnStarted | null;
        if (!start) throw new AgentsError("unavailable");
        // The first task is delivered by the runner in the background (up to 60 s); it never blocks the
        // answer. A task that did not arrive, or a delivery that failed, is recorded on the saved node.
        let settleSaved!: (nodeId: string | null) => void;
        const saved = new Promise<string | null>((resolve) => { settleSaved = resolve; });
        const tail = running.then((result) => result.firstMessage?.sent !== false, (error: unknown) => {
          console.warn("[agents] spawned agent first message failed:", logName(error));
          return false;
        }).then(async (delivered) => {
          const nodeId = await saved;
          if (!delivered && nodeId && input.task) await taskNotDelivered(ownerId, nodeId);
        }).catch((error: unknown) => {
          console.warn("[agents] first task failure not recorded:", logName(error));
        }).finally(() => background.delete(tail));
        background.add(tail);

        const at = now();
        const id = spawnedNodeId(options.computerId, start.ref, start.tab.incarnation ?? "1");
        let row: Row;
        try {
          row = await db.transaction().execute(async (trx) => {
            const inserted = await trx.insertInto("agent_nodes").values({
              id, owner_id: ownerId, computer_id: options.computerId, workspace_id: start.ref.workspaceId, tab_id: start.ref.tabId,
              pool_member_id: start.poolMemberId ?? null,
              incarnation: start.tab.incarnation ?? "1", parent_node_id: parent?.id ?? null, space_id: input.spaceId ?? null,
              name: input.name, labels: JSON.stringify(input.labels ?? {}), harness: input.harness ?? null, template: input.template ?? null,
              placement: input.target, focus: !input.background && initiator.kind === "user", pin_side: input.pinSide,
              lifetime: input.lifetime, keep: input.keep, state: "live", exit_code: null, created_by: initiator.kind,
              depth, agent_status: null, status_message: null, display_name: null, pinned: false, archived_at: null, deleted_at: null, revision: 1,
              last_progress_at: at, created_at: at, finished_at: null,
            }).returningAll().executeTakeFirstOrThrow();
            await trx.updateTable("agent_spawn_requests").set({ node_id: id }).where("owner_id", "=", ownerId)
              .where("client_request_id", "=", input.clientRequestId).execute();
            await appendAgentEvent(trx, { ownerId, type: "node.spawned", subjectKind: "node", subjectId: id, revision: 1, payload: { node: nodeFromRow(inserted) }, at });
            return inserted;
          });
        } catch (error: unknown) {
          settleSaved(null);
          // A tab without a node has no parent, no cleanup and no card: end exactly this incarnation.
          // If that fails the claim stays, so a retry ends the tab before it launches again.
          if (options.runner.discard) {
            await options.runner.discard(start.ref, start.tab.incarnation).catch((discardError: unknown) => {
              keepClaim = true;
              console.warn("[agents] unsaved spawn's terminal not ended:", logName(discardError));
            });
          } else {
            keepClaim = true;
          }
          throw error;
        }
        settleSaved(id);
        changed(ownerId);
        capture("agents_spawned", { target: input.target, initiator: initiator.kind, cross_computer: false });
        return { node: nodeFromRow(row), replayed: false };
      } catch (error: unknown) {
        // A failed spawn frees its clientRequestId so the person can retry.
        if (claimHeld && !keepClaim) {
          await release(ownerId, input.clientRequestId).catch((releaseError: unknown) => {
            console.warn("[agents] spawn request release failed:", logName(releaseError));
          });
        }
        const mapped = terminalAgentsError(error);
        if (mapped instanceof AgentsError) throw mapped;
        const code = (error as { code?: unknown }).code;
        if (code === "not_found" || code === "invalid_request") throw new AgentsError(code);
        throw error;
      } finally {
        inFlight.delete(flight);
      }
    },

    async reconcile(ownerId) {
      const claims = await db.selectFrom("agent_spawn_requests").select(["client_request_id", "created_at"]).where("owner_id", "=", ownerId)
        .where("node_id", "is", null).orderBy("created_at", "asc").limit(RECONCILE_MAX).execute();
      let cleared = 0;
      for (const claim of claims) {
        if (inFlight.has(`${ownerId}:${claim.client_request_id}`)) continue;
        try {
          await endEarlierLaunch(claim.client_request_id);
        } catch (error: unknown) {
          // Kept: the next retry or restart tries again before anything launches.
          console.warn("[agents] interrupted spawn not reconciled:", logName(error));
          continue;
        }
        const removed = await db.deleteFrom("agent_spawn_requests").where("owner_id", "=", ownerId).where("client_request_id", "=", claim.client_request_id)
          .where("node_id", "is", null).where("created_at", "=", claim.created_at).returning("client_request_id").executeTakeFirst();
        if (removed) cleared += 1;
      }
      return cleared;
    },

    async get(ownerId, nodeId) {
      const row = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("id", "=", nodeId)
        .where("deleted_at", "is", null).executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return nodeFromRow(row);
    },

    async children(ownerId, nodeId, tree) {
      await this.get(ownerId, nodeId);
      if (!tree) {
        const rows = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("parent_node_id", "=", nodeId)
          .where("deleted_at", "is", null).orderBy("created_at", "asc").limit(MAX_NODE_CHILDREN).execute();
        return rows.map(nodeFromRow);
      }
      // The whole subtree, breadth first; depth is capped at 4, so this is at most 4 rounds.
      const result: AgentNode[] = [];
      let frontier = [nodeId];
      for (let level = 0; level < MAX_SPAWN_DEPTH && frontier.length > 0 && result.length < MAX_NODE_CHILDREN; level += 1) {
        const rows = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("parent_node_id", "in", frontier)
          .where("deleted_at", "is", null).orderBy("created_at", "asc").limit(MAX_NODE_CHILDREN - result.length).execute();
        result.push(...rows.map(nodeFromRow));
        frontier = rows.map((row) => row.id);
      }
      return result;
    },

    async forTab(ownerId, tab) {
      const row = await latestForTab(ownerId, tab);
      return row ? nodeFromRow(row) : null;
    },

    async close() {
      limiter.clear();
      await Promise.allSettled([...background]);
    },
  };
}


