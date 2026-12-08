import type { StudioStatusKind } from "../icon-map.js";
import type { TreeComputer, TreeProject } from "../model/session-tree.js";
import type { ComputerEntry, ComputersState } from "./create-computers-store.js";
import { displayComputerName } from "./local-computer-source.js";

export const STALE_AFTER_MS = 60_000;

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Computer row meta: running count, "idle", or the honest failure state ("couldn't refresh · 14:02"). */
export function computerEntryMeta(entry: ComputerEntry, now: number): string {
  if (entry.connection === "reconnecting") return "reconnecting";
  if (entry.connection === "offline") {
    if (entry.retry && !entry.retryStopped) return `retry ${entry.retry.attempt}`;
    return entry.observedAt ? `last seen ${clock(entry.observedAt)}` : "offline";
  }
  if (entry.summaryState === "failed" && entry.failedAt) return entry.summary ? `couldn't refresh · ${clock(entry.failedAt)}` : "couldn't load";
  if (!entry.summary) return entry.summaryState === "loading" ? "…" : "—";
  const running = entry.summary.terminals.working + entry.summary.terminals.needsYou + entry.summary.chats.working + entry.summary.chats.needsYou;
  if (entry.observedAt !== null && now - entry.observedAt > STALE_AFTER_MS) return `last seen ${clock(entry.observedAt)}`;
  return running > 0 ? `${running} running` : "idle";
}

export function isStale(entry: ComputerEntry, now: number): boolean {
  return entry.observedAt === null ? entry.summaryState === "failed" : now - entry.observedAt > STALE_AFTER_MS || entry.summaryState === "failed";
}

/** Store entries → sidebar tree computers, sessions grouped by project/workspace group. */
export function computersToTree(state: ComputersState, now: number, exclude: ReadonlySet<string> = new Set()): TreeComputer[] {
  return state.order.filter((id) => !exclude.has(id)).map((id) => {
    const entry = state.computers[id]!;
    const groups = new Map<string, TreeProject["sessions"][number][]>();
    for (const session of entry.sessions) {
      const list = groups.get(session.group) ?? [];
      const status: StudioStatusKind = entry.connection === "offline" ? "offline" : session.status;
      list.push({ id: session.id, title: session.title, kind: session.kind, status, meta: entry.connection === "offline" ? "Offline" : undefined });
      groups.set(session.group, list);
    }
    return {
      id: entry.id,
      label: displayComputerName(entry.label),
      kind: entry.matrixKind === "owned" ? "owned" : "matrix",
      connection: entry.connection,
      stale: isStale(entry, now),
      meta: computerEntryMeta(entry, now),
      projects: [...groups.entries()].map(([group, sessions]) => ({ id: group, name: group === "main" ? "Terminals" : group, ...(group === "main" ? { loose: true } : {}), sessions })),
    } satisfies TreeComputer;
  });
}
