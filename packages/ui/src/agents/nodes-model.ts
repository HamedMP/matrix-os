import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";

/** SPN-6: at most six child cards show; the rest are "+N". */
export const CHILD_STRIP_MAX_CARDS = 6;

/** LIV-1 marks a status stale once its last progress report is over a minute old. */
export function isStaleProgress(lastProgressAt: string, now: number): boolean {
  return now - Date.parse(lastProgressAt) > 60_000;
}

export type NodeAttention = "needs_you" | "working" | "failed" | "done" | "idle";

/** Where a node sits in Running (INB-7): Needs you → Working → Failed → Done today. */
export function nodeAttention(node: AgentNode): NodeAttention {
  if (node.state === "finished" || node.state === "removed") return node.exitCode === 0 || node.exitCode === null ? "done" : "failed";
  if (node.state === "failed") return "failed";
  if (node.agentStatus === "blocked") return "needs_you";
  if (node.agentStatus === "error") return "failed";
  if (node.agentStatus === "done") return "done";
  if (node.agentStatus === "working" || node.state === "starting") return "working";
  return "idle";
}

export const NODE_ATTENTION_ORDER = ["needs_you", "working", "failed", "done", "idle"] as const satisfies readonly NodeAttention[];
const RANK: Record<NodeAttention, number> = { needs_you: 0, working: 1, failed: 2, done: 3, idle: 4 };

export interface ChildStripModel {
  cards: AgentNode[];
  overflow: number;
  finished: AgentNode[];
  /** "2 running · 1 needs you · 2 finished" (information scent). */
  breakdown: string;
}

/** SPN-6/7: live children as cards (needs-you first), finished ones folded into one chip. */
export function childStrip(children: readonly AgentNode[], cleared: ReadonlySet<string> = new Set()): ChildStripModel {
  const live = children.filter((child) => child.state === "live" || child.state === "starting")
    .sort((a, b) => RANK[nodeAttention(a)] - RANK[nodeAttention(b)] || a.createdAt.localeCompare(b.createdAt));
  const finished = children.filter((child) => (child.state === "finished" || child.state === "failed") && !cleared.has(child.id));
  const needs = live.filter((child) => nodeAttention(child) === "needs_you").length;
  const parts = [`${live.length - needs} running`, ...(needs ? [`${needs} needs you`] : []), ...(finished.length ? [`${finished.length} finished`] : [])];
  return { cards: live.slice(0, CHILD_STRIP_MAX_CARDS), overflow: Math.max(0, live.length - CHILD_STRIP_MAX_CARDS), finished, breakdown: parts.join(" · ") };
}

/** "2 finished · docs-sync exited 0 · lint done" */
export function finishedChipText(finished: readonly AgentNode[]): string {
  const detail = finished.slice(0, 3).map((node) => (node.exitCode === null ? `${node.name} done` : `${node.name} exited ${node.exitCode}`));
  return [`${finished.length} finished`, ...detail].join(" · ");
}

export interface NodeGroup { root: AgentNode; children: AgentNode[] }

export function groupAttention({ root, children }: NodeGroup): NodeAttention {
  const rank = Math.min(RANK[nodeAttention(root)], ...children.map((child) => RANK[nodeAttention(child)]));
  return NODE_ATTENTION_ORDER[rank] ?? "idle";
}

/** Roots (no parent on this computer) with their direct children, roots needing the person first. */
export function nodeGroups(nodes: readonly AgentNode[]): NodeGroup[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map<string, AgentNode[]>();
  for (const node of nodes) {
    if (!node.parentNodeId || !byId.has(node.parentNodeId)) continue;
    const list = children.get(node.parentNodeId) ?? [];
    list.push(node);
    children.set(node.parentNodeId, list);
  }
  const roots = nodes.filter((node) => !node.parentNodeId || !byId.has(node.parentNodeId));
  return roots.map((root) => ({ root, children: children.get(root.id) ?? [] }))
    .sort((a, b) => RANK[groupAttention(a)] - RANK[groupAttention(b)] || b.root.createdAt.localeCompare(a.root.createdAt));
}

export interface TreeRow { node: AgentNode; depth: number }

/** Depth-first rows, parents before children, siblings oldest first. */
export function treeRows(nodes: readonly AgentNode[]): TreeRow[] {
  const byParent = new Map<string | null, AgentNode[]>();
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    const key = node.parentNodeId && ids.has(node.parentNodeId) ? node.parentNodeId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), node]);
  }
  const rows: TreeRow[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const node of (byParent.get(parent) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      rows.push({ node, depth });
      if (depth < 6) visit(node.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}
