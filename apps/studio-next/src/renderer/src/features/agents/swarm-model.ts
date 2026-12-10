import type { ActivityInboxItem } from "@matrix-os/contracts/agents-orchestration";
import { isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import type { NodeEntry, RunningStatus } from "./running-model";
import { nodeStatus, visibleOnRunning } from "./running-model";

export type SwarmChip = "all" | "needs-you" | "working" | "done" | "failed";

export interface SwarmRow {
  entry: NodeEntry;
  status: RunningStatus;
  /** The open question that blocks this agent, if its computer's inbox has one for its terminal. */
  question: ActivityInboxItem | null;
}

/** The inbox item that belongs to a node: same terminal tab, or the node itself. */
export function questionFor(entry: NodeEntry, items: readonly ActivityInboxItem[]): ActivityInboxItem | null {
  return items.find((item) => isNeedsYou(item.kind) && (
    ((item.target.kind === "terminal" || item.target.kind === "approval") && item.target.tabId === entry.node.tabId)
    || (item.target.kind === "node" && item.target.nodeId === entry.node.id)
  )) ?? null;
}

export function swarmRows(nodes: readonly NodeEntry[], items: ReadonlyArray<{ item: ActivityInboxItem; slot: string }>, now: Date = new Date()): SwarmRow[] {
  return nodes
    // The same agents Agents › Running counts (done ones only from today), so the two pages agree.
    .filter((entry) => visibleOnRunning(entry.node, now))
    .map((entry) => {
      const question = questionFor(entry, items.filter((candidate) => candidate.slot === entry.slot).map((candidate) => candidate.item));
      const status = question ? "needs-you" : nodeStatus(entry.node);
      return { entry, status, question };
    })
    // Figma 5.2: what needs you first, then working, failed, done; newest first inside each.
    .sort((a, b) => RANK[a.status] - RANK[b.status] || b.entry.node.lastProgressAt.localeCompare(a.entry.node.lastProgressAt));
}

const RANK: Record<RunningStatus, number> = { "needs-you": 0, working: 1, failed: 2, done: 3, idle: 4 };

export function chipMatches(row: SwarmRow, chip: SwarmChip): boolean {
  return chip === "all" || row.status === chip;
}

export function matchesQuery(row: SwarmRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const { node } = row.entry;
  return [node.name, node.harness ?? "", node.labels.project ?? "", node.statusMessage ?? ""].some((part) => part.toLowerCase().includes(q));
}

export function chipCountsOf(rows: readonly SwarmRow[]): Record<SwarmChip, number> {
  const counts: Record<SwarmChip, number> = { all: rows.length, "needs-you": 0, working: 0, done: 0, failed: 0 };
  for (const row of rows) if (row.status !== "idle") counts[row.status] += 1;
  return counts;
}
