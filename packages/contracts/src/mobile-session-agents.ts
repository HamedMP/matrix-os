import type { AgentNode } from "./mobile.js";

/**
 * M3.7 Steer or queue (`3218:190959`), M3.9 Children (`3218:191290`) and
 * M3.10 Child blocked (`3218:191444`) on phones, shared by Native and Web Mobile.
 * "Queue after this step" belongs to chat sessions (WS-5); a terminal agent has
 * no queue producer, so it is not offered here.
 *
 * swarm-stub: `broadcastRequestFor` mirrors WS-4's `BroadcastRequestSchema`
 * (`agents.broadcast`, draft #4264, at most 20 recipients). Replace with the producer's when it lands (D23).
 */
export const BROADCAST_MAX = 20;

function live(child: AgentNode): boolean {
  return child.status !== "done" && child.status !== "failed";
}

export type SteerMode = "now" | "all";

/** The Steer sheet's choices: Steer now, and Send to all while children are still running. */
export function steerModes(children: readonly AgentNode[]): { mode: SteerMode; title: string; detail: string }[] {
  const running = children.filter(live).length;
  return [
    { mode: "now", title: "Steer now", detail: "Read at the next step · nothing is interrupted" },
    ...(running > 0 ? [{
      mode: "all" as const,
      title: `Send to all ${running} ${running === 1 ? "child" : "children"}`,
      detail: "Every child still running reads it at its next step",
    }] : []),
  ];
}

/** `agents.broadcast`: one note to the live children, at most 20. */
export function broadcastRequestFor(children: readonly AgentNode[], text: string, clientRequestId: string) {
  return {
    nodeIds: children.filter(live).slice(0, BROADCAST_MAX).map((child) => child.id),
    text: text.trim(),
    clientRequestId,
  };
}

const ORDER: Record<AgentNode["status"], number> = { needs_you: 0, working: 1, idle: 2, done: 3, failed: 4 };

function age(startedAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - startedAt) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
}

function trailing(child: AgentNode, now: number): string {
  if (child.status === "needs_you") return "Needs you";
  if (child.status === "done") return "Done";
  if (child.status === "failed") return "Failed";
  return age(child.startedAt, now);
}

/** The "See all" sheet: counts, then every child, the one that needs you first. */
export function childrenSheetView(children: readonly AgentNode[], now: number) {
  const running = children.filter((child) => child.status === "working" || child.status === "idle").length;
  const needsYou = children.filter((child) => child.status === "needs_you").length;
  const finished = children.length - running - needsYou;
  const rows = [...children]
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.startedAt - b.startedAt)
    .map((child) => ({
      id: child.id,
      status: child.status,
      title: [child.name, child.harness].filter(Boolean).join(" · "),
      detail: [child.where.label, child.lastLine].filter(Boolean).join(" · "),
      trailing: trailing(child, now),
    }));
  return {
    title: `Children · ${children.length}`,
    subtitle: `${running} running · ${needsYou} needs you · ${finished} finished`,
    rows,
  };
}

/** "api-tests · child of fix-ci", over a blocked child's request in its parent. */
export function childBlockedLabel(child: AgentNode, parentName: string): string {
  return `${child.name} · child of ${parentName}`;
}

/**
 * Each blocked child with the Inbox item it waits on: named by `inboxItemId`
 * where the node carries one, else the item whose session is the child's
 * (WS-4 nodes do not name their Inbox item; its target names the pane).
 */
export function blockedChildItems<T extends { id: string; computerId: string; sessionRef?: string }>(
  children: readonly AgentNode[],
  needsYou: readonly T[],
  parentComputerId: string,
): { child: AgentNode; item: T }[] {
  return children.flatMap((child) => {
    if (child.status !== "needs_you") return [];
    const computerId = child.where.computerId ?? parentComputerId;
    const item = needsYou.find((candidate) => (child.inboxItemId ? candidate.id === child.inboxItemId
      : Boolean(child.sessionRef) && candidate.sessionRef === child.sessionRef && candidate.computerId === computerId));
    return item ? [{ child, item }] : [];
  });
}
