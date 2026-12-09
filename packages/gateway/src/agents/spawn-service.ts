import type { Kysely, Selectable } from "kysely";
import {
  AgentNodeSchema, MAX_SPAWN_DEPTH, type AgentNode, type SpawnHarness, type SpawnRequest, type SpawnResponse,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentNodesTable, AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import { AgentsError } from "./errors.js";
import { createRateLimiter, type RateLimiter } from "./rate-limit.js";
import { resolveWithinHome } from "../path-security.js";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";

type Row = Selectable<AgentNodesTable>;
export interface TabRef { workspaceId: string; tabId: string }

/** The launcher reports the pool member actually used by this specific tab incarnation. */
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
    onStarted?: (started: SpawnStarted) => void;
  }): Promise<{ ref: TabRef; firstMessage?: { sent: boolean } }>;
}

const HARNESS_ARGV: Record<Exclude<SpawnHarness, "shell">, string[]> = {
  claude: ["claude"], codex: ["codex"], opencode: ["opencode"], pi: ["pi"], agy: ["agy"], hermes: ["hermes"],
};
/** Per parent 10/min (burst 20); per owner 60/min (spec Resource management). */
const PARENT_RATE = { perMinute: 10, burst: 20 };
const OWNER_RATE = { perMinute: 60, burst: 60 };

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
  spawn(ownerId: string, input: SpawnRequest, initiator: { kind: "user" } | { kind: "agent"; tab: TabRef }): Promise<SpawnResponse>;
  get(ownerId: string, nodeId: string): Promise<AgentNode>;
  children(ownerId: string, nodeId: string, tree: boolean): Promise<AgentNode[]>;
  /** The node for a terminal tab, if one was spawned or adopted there. */
  forTab(ownerId: string, tab: TabRef): Promise<AgentNode | null>;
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
}): SpawnService {
  const capture = safeAnalytics(options.analytics);
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const limiter = options.limiter ?? createRateLimiter(() => now().getTime());
  const background = new Set<Promise<unknown>>();
  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] spawn change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };
  const nodeKey = (tab: TabRef, incarnation: string) => `${options.computerId ?? "local"}:${tab.workspaceId}:${tab.tabId}:${incarnation}`;

  async function latestForTab(ownerId: string, tab: TabRef): Promise<Row | undefined> {
    return db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("workspace_id", "=", tab.workspaceId)
      .where("tab_id", "=", tab.tabId).where("deleted_at", "is", null).orderBy("created_at", "desc").limit(1).executeTakeFirst();
  }

  /** A pane that was not spawned through here (a person opened it) becomes a depth-0 node when it spawns. */
  async function adopt(ownerId: string, tab: TabRef): Promise<Row> {
    const existing = await latestForTab(ownerId, tab);
    if (existing) return existing;
    const at = now();
    const id = nodeKey(tab, "adopted");
    await db.insertInto("agent_nodes").values({
      id, owner_id: ownerId, computer_id: options.computerId, workspace_id: tab.workspaceId, tab_id: tab.tabId, incarnation: "adopted",
      parent_node_id: null, space_id: null, name: "Terminal", labels: "{}", harness: null, template: null, placement: "tab", focus: false,
      pin_side: false, lifetime: "outlive", keep: true, state: "live", exit_code: null, created_by: "user", depth: 0, agent_status: null, status_message: null, display_name: null,
      pinned: false, archived_at: null, deleted_at: null, revision: 1, last_progress_at: at, created_at: at, finished_at: null,
    }).onConflict((conflict) => conflict.column("id").doNothing()).execute();
    return (await db.selectFrom("agent_nodes").selectAll().where("id", "=", id).executeTakeFirstOrThrow());
  }

  async function release(ownerId: string, clientRequestId: string): Promise<void> {
    await db.deleteFrom("agent_spawn_requests").where("owner_id", "=", ownerId).where("client_request_id", "=", clientRequestId)
      .where("node_id", "is", null).execute();
  }

  return {
    async spawn(ownerId, input, initiator) {
      if (input.target === "computer" || (input.computerId && input.computerId !== options.computerId)) {
        // XC-3: another computer needs the computerLink adapter (Stack C).
        throw new AgentsError("unavailable");
      }
      // Idempotency first: a retry returns the node it already made.
      const claimed = await db.insertInto("agent_spawn_requests").values({
        owner_id: ownerId, client_request_id: input.clientRequestId, node_id: null, created_at: now(),
      }).onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).returning("node_id").executeTakeFirst();
      if (!claimed) {
        const prior = await db.selectFrom("agent_spawn_requests").select("node_id").where("owner_id", "=", ownerId)
          .where("client_request_id", "=", input.clientRequestId).executeTakeFirst();
        if (!prior?.node_id) throw new AgentsError("conflict");
        return { node: await this.get(ownerId, prior.node_id), replayed: true };
      }
      try {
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
          onStarted: (value) => { started = value; resolveStarted(); },
        });
        await Promise.race([startedSignal, running]);
        const start = started as SpawnStarted | null;
        if (!start) throw new AgentsError("unavailable");
        // The first task is delivered by the runner in the background (up to 60 s); it never blocks the answer.
        const tail = running.catch((error: unknown) => {
          console.warn("[agents] spawned agent first message failed:", error instanceof Error ? error.name : "unknown_error");
        }).finally(() => background.delete(tail));
        background.add(tail);

        const at = now();
        const id = nodeKey(start.ref, start.tab.incarnation ?? "1");
        const row = await db.transaction().execute(async (trx) => {
          const inserted = await trx.insertInto("agent_nodes").values({
            id, owner_id: ownerId, computer_id: options.computerId, workspace_id: start.ref.workspaceId, tab_id: start.ref.tabId,
            incarnation: start.tab.incarnation ?? "1", parent_node_id: parent?.id ?? null, space_id: input.spaceId ?? null,
            pool_member_id: start.poolMemberId ?? null,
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
        changed(ownerId);
        capture("agents_spawned", { target: input.target, initiator: initiator.kind, cross_computer: false });
        return { node: nodeFromRow(row), replayed: false };
      } catch (error: unknown) {
        // A failed spawn frees its clientRequestId so the person can retry.
        await release(ownerId, input.clientRequestId).catch((releaseError: unknown) => {
          console.warn("[agents] spawn request release failed:", releaseError instanceof Error ? releaseError.name : "unknown_error");
        });
        if (error instanceof AgentsError) throw error;
        const code = (error as { code?: unknown }).code;
        if (code === "not_found" || code === "invalid_request") throw new AgentsError(code);
        throw error;
      }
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
          .where("deleted_at", "is", null).orderBy("created_at", "asc").limit(1_000).execute();
        return rows.map(nodeFromRow);
      }
      // The whole subtree, breadth first; depth is capped at 4, so this is at most 4 rounds.
      const result: AgentNode[] = [];
      let frontier = [nodeId];
      for (let level = 0; level < MAX_SPAWN_DEPTH && frontier.length > 0 && result.length < 1_000; level += 1) {
        const rows = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("parent_node_id", "in", frontier)
          .where("deleted_at", "is", null).orderBy("created_at", "asc").limit(1_000 - result.length).execute();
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


