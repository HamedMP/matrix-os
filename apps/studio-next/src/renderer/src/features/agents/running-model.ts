import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { AgentStatus } from "@matrix-os/studio-ui";

/** One agent node and the computer it was read from (the node's own computerId can be null). */
export interface NodeEntry { node: AgentNode; slot: string }

export type GroupBy = "status" | "machine" | "project";
export type RunningStatus = Extract<AgentStatus, "needs-you" | "working" | "failed" | "done" | "idle">;

/** Card view of one agent (Figma 3c.1 `3039:4549`, Studio/Terminal card 3031:478). */
export interface RunningCard {
  id: string;
  /** The node on its own computer (`slot`), for sends. */
  nodeId: string;
  slot: string;
  status: RunningStatus;
  title: string;
  /** "Needs you", "2m", a failed card's time in red. */
  meta: string;
  harness: string;
  where: string;
  lastLine: string | null;
  project: string | null;
  workspaceId: string;
  tabId: string;
  at: string;
}

export interface RunningGroup { id: string; label: string; status: RunningStatus | null; cards: RunningCard[] }

const STATUS_ORDER: readonly RunningStatus[] = ["needs-you", "working", "failed", "done", "idle"];
const STATUS_GROUP: Record<RunningStatus, string> = { "needs-you": "Needs you", working: "Working", failed: "Failed", done: "Done today", idle: "Idle" };
const LINE_LEAD: Record<RunningStatus, string> = { "needs-you": "?", working: "›", failed: "✗", done: "✓", idle: "·" };

/** LIV-1 agent status plus the node lifecycle, as one lane. Unknown reads as idle, never as working. */
export function nodeStatus(node: AgentNode): RunningStatus {
  if (node.state === "failed" || node.agentStatus === "error" || (node.exitCode !== null && node.exitCode !== 0)) return "failed";
  if (node.agentStatus === "blocked") return "needs-you";
  if (node.agentStatus === "working" || node.state === "starting") return "working";
  if (node.agentStatus === "done" || node.state === "finished") return "done";
  return "idle";
}

/** "now", "2m", "3h", "2d". */
export function ago(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** "just now", "2m ago". */
export function since(iso: string, now: Date = new Date()): string {
  const short = ago(iso, now);
  return short === "now" ? "just now" : `${short} ago`;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Agents on Running: not archived, not removed, and finished ones only on the day they finished. */
export function visibleOnRunning(node: AgentNode, now: Date): boolean {
  if (node.archived || node.state === "removed") return false;
  const status = nodeStatus(node);
  if (status === "done") return sameDay(new Date(node.lastProgressAt), now);
  return true;
}

export function cardOf(entry: NodeEntry, computerLabel: string, now: Date): RunningCard {
  const { node } = entry;
  const status = nodeStatus(node);
  const harness = node.harness ?? node.template ?? "shell";
  const message = node.statusMessage?.trim() || (status === "failed" && node.exitCode !== null ? `exit ${node.exitCode}` : "");
  return {
    id: `${entry.slot}:${node.id}`,
    nodeId: node.id,
    slot: entry.slot,
    status,
    title: node.name,
    meta: status === "needs-you" ? "Needs you" : ago(node.lastProgressAt, now),
    harness,
    where: `${harness} · ${computerLabel}`,
    lastLine: message ? `${LINE_LEAD[status]} ${message}` : null,
    project: node.labels.project?.trim() || null,
    workspaceId: node.workspaceId,
    tabId: node.tabId,
    at: node.lastProgressAt,
  };
}

/** Running grouped the way the header's Status / Machine / Project control asks; empty groups drop out. */
export function groupCards(cards: readonly RunningCard[], by: GroupBy, labelOf: (slot: string) => string): RunningGroup[] {
  const byRecent = (a: RunningCard, b: RunningCard) => b.at.localeCompare(a.at);
  if (by === "status") {
    return STATUS_ORDER
      .map((status) => ({ id: status, label: STATUS_GROUP[status], status, cards: cards.filter((card) => card.status === status).sort(byRecent) }))
      .filter((group) => group.cards.length > 0);
  }
  const keyOf = (card: RunningCard) => (by === "machine" ? card.slot : card.project ?? "");
  const groups = new Map<string, RunningCard[]>();
  for (const card of cards) groups.set(keyOf(card), [...(groups.get(keyOf(card)) ?? []), card]);
  const rank = (card: RunningCard) => STATUS_ORDER.indexOf(card.status);
  return [...groups.entries()]
    .map(([key, list]) => ({
      id: key || "none",
      label: by === "machine" ? labelOf(key) : key || "No project",
      status: null,
      cards: list.sort((a, b) => rank(a) - rank(b) || byRecent(a, b)),
    }))
    .sort((a, b) => (a.id === "none" ? 1 : b.id === "none" ? -1 : a.label.localeCompare(b.label)));
}
