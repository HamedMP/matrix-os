import { sql, type Kysely } from "kysely";
import {
  AgentNodeSchema, type AgentEventPage, type AgentNode, type AgentWaitInput, type AgentWaitResult, type AgentsServerFrame,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "./database.js";
import { AgentsError } from "./errors.js";
import { nodeFromRow, type TabRef } from "./spawn-service.js";
import type { AgentsStreamHub } from "./stream-hub.js";
import type { TerminalReadResult } from "../terminal-agent/verbs.js";

export type ReadAgentTerminal = (ref: TabRef, incarnation: string, lines: number) => Promise<TerminalReadResult | null>;

function condition(node: AgentNode, input: AgentWaitInput): AgentWaitResult | undefined {
  if (input.nodeId && input.nodeId !== node.id || input.goal && input.goal !== node.labels.goal) return;
  let reason: AgentWaitResult["reason"];
  if (node.state === "removed") reason = "removed";
  else if (node.state === "failed" || node.agentStatus === "error") reason = "failed";
  else if (node.state === "finished") reason = node.exitCode === 0 ? "done" : "failed";
  else if (node.agentStatus === "blocked" || node.agentStatus === "done" || node.agentStatus === "idle") reason = node.agentStatus;
  else return;
  if (input.until === "any" || input.until === reason || reason === "failed" || reason === "removed" || node.state === "finished") {
    return { reason, nodeId: node.id };
  }
}

/** Subscribe before reading the snapshot so a commit between the two cannot be lost. */
async function observe<T>(stream: AgentsStreamHub, owner: string, cursor: number | null, timeoutMs: number, signal: AbortSignal | undefined,
  frame: (frame: AgentsServerFrame) => T | undefined, stop: (reason: "timeout" | "cancelled" | "unavailable") => T,
  snapshot?: () => Promise<T | undefined>): Promise<T> {
  if (signal?.aborted) return stop("cancelled");
  let finish!: (value: T) => void;
  const result = new Promise<T>(resolve => { finish = resolve; });
  const abort = () => finish(stop("cancelled"));
  signal?.addEventListener("abort", abort, { once: true });
  const timer = timeoutMs > 0 ? setTimeout(() => finish(stop("timeout")), timeoutMs) : undefined;
  try {
    const subscription = await stream.subscribe(owner, cursor, {
      send(value) {
        const match = frame(value);
        if (match !== undefined) finish(match);
      },
      close: () => finish(stop("unavailable")),
    });
    try {
      const current = await snapshot?.();
      if (current !== undefined) finish(current);
      if (timeoutMs === 0) finish(stop("timeout"));
      return await result;
    } finally { subscription.close(); }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function createAgentObservations(db: Kysely<AgentsDatabase>, stream: AgentsStreamHub, readTerminal?: ReadAgentTerminal) {
  const rows = (owner: string) => db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", owner).where("deleted_at", "is", null);
  return {
    async read(owner: string, id: string, lines: number) {
      const node = await rows(owner).where("id", "=", id).executeTakeFirst();
      if (!node) throw new AgentsError("not_found");
      if (!readTerminal) throw new AgentsError("unavailable");
      const data = await readTerminal({ workspaceId: node.workspace_id, tabId: node.tab_id }, node.incarnation, lines);
      if (!data) throw new AgentsError("not_found");
      const limit = 16_384;
      return { screen: data.screen.slice(-limit), history: data.history.slice(-limit),
        incomplete: Boolean(data.incomplete || data.screen.length > limit || data.history.length > limit || node.agent_status === "working") };
    },
    wait(owner: string, input: AgentWaitInput, signal?: AbortSignal): Promise<AgentWaitResult> {
      let cursor = input.after ?? 0;
      return observe<AgentWaitResult>(stream, owner, input.after ?? null, input.timeoutMs, signal, frame => {
        if (frame.type === "resync_required") return { reason: "resync", cursor: frame.seq };
        if (frame.type === "ready" && input.after === undefined) cursor = frame.seq;
        if (frame.type !== "event") return;
        cursor = frame.seq;
        if (frame.event.subjectKind !== "node") return;
        const { type, subjectId, payload } = frame.event;
        if (type === "result.published" || type === "watchdog.stall") {
          const forTarget = input.nodeId ? subjectId === input.nodeId : (payload as { goal?: unknown } | null)?.goal === input.goal;
          const reason = type === "result.published" ? "result" : "stalled";
          if (forTarget && (input.until === "any" || input.until === reason)) return { reason, nodeId: subjectId, cursor };
          return;
        }
        const node = AgentNodeSchema.safeParse((payload as { node?: unknown } | null)?.node);
        const match = node.success ? condition(node.data, input) : undefined;
        if (match) return { ...match, cursor };
      }, reason => ({ reason, cursor }), async () => {
        if (input.after !== undefined) return;
        const query = rows(owner);
        const nodes = input.nodeId ? await query.where("id", "=", input.nodeId).execute()
          : await query.where(sql<boolean>`labels ->> 'goal' = ${input.goal}`).orderBy("last_progress_at", "desc").limit(256).execute();
        if (input.nodeId && !nodes.length) return { reason: "not_found", cursor };
        for (const row of nodes) {
          const match = condition(nodeFromRow(row), input);
          if (match) return { ...match, cursor };
        }
      });
    },
    async events(owner: string, input: { after?: number; timeoutMs: number }, signal?: AbortSignal): Promise<AgentEventPage> {
      let cursor = input.after ?? 0;
      const events: AgentEventPage["events"] = [];
      const page = (reason: AgentEventPage["reason"]) => ({ cursor, events, reason });
      const result = await observe(stream, owner, input.after ?? null, input.timeoutMs, signal, frame => {
        if (frame.type === "ready" && input.after === undefined) cursor = frame.seq;
        if (frame.type === "resync_required") { cursor = frame.seq; return page("resync"); }
        if (frame.type !== "event" || events.length >= 32) return;
        const { type, subjectId, subjectKind, revision, at } = frame.event;
        events.push({ seq: frame.seq, event: { type, subjectId, subjectKind, revision, at } });
        cursor = frame.seq;
        return page("events");
      }, page);
      return { ...result, reason: events.length ? "events" : result.reason, cursor, events };
    },
  };
}
