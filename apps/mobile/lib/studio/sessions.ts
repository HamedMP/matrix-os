// swarm-stub: session tree / grouping from WS-3 @matrix-os/ui/studio/model
import type { ConnectionView } from "@/lib/studio/connection-grace";
import type { SessionStatus, StudioComputer, StudioSession, SummaryState } from "@/lib/studio/model";

export type SessionFilter = "all" | "needs_you" | "working" | "done";
export const SESSION_PAGE_SIZE = 50;

export interface SessionPrefs {
  /** `computerId/sessionId` keys. */
  pinned: ReadonlySet<string>;
  archived: ReadonlySet<string>;
}

export function sessionKey(session: Pick<StudioSession, "computerId" | "id">): string {
  return `${session.computerId}/${session.id}`;
}

const STATUS_ORDER: Record<SessionStatus, number> = {
  needs_you: 0, working: 1, failed: 2, idle: 3, offline: 4, done: 5,
};

function matches(filter: SessionFilter, status: SessionStatus): boolean {
  if (filter === "all") return true;
  if (filter === "done") return status === "done" || status === "failed";
  return status === filter;
}

export interface FilterCounts {
  needs_you: number;
  working: number;
  done: number;
}

export function filterCounts(sessions: readonly StudioSession[]): FilterCounts {
  const counts: FilterCounts = { needs_you: 0, working: 0, done: 0 };
  for (const session of sessions) {
    if (session.status === "needs_you") counts.needs_you += 1;
    else if (session.status === "working") counts.working += 1;
    else if (session.status === "done" || session.status === "failed") counts.done += 1;
  }
  return counts;
}

export function filterLabel(filter: SessionFilter, counts: FilterCounts): string {
  if (filter === "all") return "All";
  if (filter === "needs_you") return counts.needs_you > 0 ? `Needs you · ${counts.needs_you}` : "Needs you";
  if (filter === "working") return counts.working > 0 ? `Working · ${counts.working}` : "Working";
  return "Done";
}

export interface SessionSection {
  key: string;
  title: string;
  computerId: string;
  /** "loading" and "error" sections render their own state instead of rows. */
  state: "ok" | "loading" | "error" | "reconnecting" | "offline";
  data: StudioSession[];
  /** Rows beyond the first page, loaded on demand (paged 50). */
  hiddenCount: number;
}

function sortRows(rows: StudioSession[], prefs: SessionPrefs): StudioSession[] {
  return [...rows].sort((a, b) => {
    const pinA = prefs.pinned.has(sessionKey(a)) ? 0 : 1;
    const pinB = prefs.pinned.has(sessionKey(b)) ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;
    const order = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (order !== 0) return order;
    return a.name.localeCompare(b.name);
  });
}

function page(rows: StudioSession[], pages: number): { data: StudioSession[]; hiddenCount: number } {
  const limit = SESSION_PAGE_SIZE * Math.max(1, pages);
  return { data: rows.slice(0, limit), hiddenCount: Math.max(0, rows.length - limit) };
}

export interface GroupInput {
  computers: readonly StudioComputer[];
  states: Readonly<Record<string, SummaryState>>;
  selection: string;
  filter: SessionFilter;
  prefs: SessionPrefs;
  /** Pages shown per section key; 1 by default. */
  pages?: Readonly<Record<string, number>>;
  /** Grace-windowed connection per computer; missing means connected. */
  connection?: Readonly<Record<string, ConnectionView>>;
}

/**
 * Studio rows (MB-S2): grouped per computer for All, and per project then
 * chats for one computer. Archived rows are left out; pinned rows lead.
 */
export function groupSessions(input: GroupInput): SessionSection[] {
  const { computers, states, selection, filter, prefs } = input;
  const pages = input.pages ?? {};
  const visible = selection === "all" ? computers : computers.filter((computer) => computer.id === selection);
  const sections: SessionSection[] = [];
  for (const computer of visible) {
    // Without connection facts there is no grace window to apply.
    const view = input.connection ? input.connection[computer.id] ?? "connected" : null;
    const raw = states[computer.id];
    // Inside the 800 ms grace a failed refresh is not shown yet.
    const state: SummaryState | undefined = raw?.kind === "error" && view === "connected" ? { kind: "loading" } : raw;
    if (computer.availability === "unavailable" && state?.kind !== "ok") {
      sections.push({ key: computer.id, title: computer.label, computerId: computer.id, state: "offline", data: [], hiddenCount: 0 });
      continue;
    }
    if (!state || state.kind !== "ok") {
      // Past the grace window, a computer with no rows shows the same state as its card.
      const failed: SessionSection["state"] = view === "offline" ? "offline" : view === "reconnecting" ? "reconnecting" : "error";
      sections.push({ key: computer.id, title: computer.label, computerId: computer.id, state: state?.kind === "error" ? failed : "loading", data: [], hiddenCount: 0 });
      continue;
    }
    const rows = state.summary.sessions.filter((session) => !prefs.archived.has(sessionKey(session)) && matches(filter, session.status));
    const offline = computer.availability === "unavailable" || view === "offline";
    const sectionState: SessionSection["state"] = offline ? "offline" : view === "reconnecting" ? "reconnecting" : "ok";
    if (selection === "all") {
      const paged = page(sortRows(rows, prefs), pages[computer.id] ?? 1);
      sections.push({ key: computer.id, title: `${computer.label} · ${rows.length}`, computerId: computer.id, state: sectionState, ...paged });
      continue;
    }
    const byProject = new Map<string, StudioSession[]>();
    const chats: StudioSession[] = [];
    for (const row of rows) {
      if (row.kind === "chat" || !row.project) {
        chats.push(row);
        continue;
      }
      const list = byProject.get(row.project) ?? [];
      list.push(row);
      byProject.set(row.project, list);
    }
    for (const [project, list] of [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const key = `${computer.id}#${project}`;
      sections.push({ key, title: `${project} · ${list.length}`, computerId: computer.id, state: sectionState, ...page(sortRows(list, prefs), pages[key] ?? 1) });
    }
    if (chats.length > 0 || byProject.size === 0) {
      const key = `${computer.id}#other`;
      const title = byProject.size === 0 ? `${computer.label} · ${chats.length}` : `Other · ${chats.length}`;
      sections.push({ key, title, computerId: computer.id, state: sectionState, ...page(sortRows(chats, prefs), pages[key] ?? 1) });
    }
  }
  return sections;
}

export function allSessions(states: Readonly<Record<string, SummaryState>>): StudioSession[] {
  return Object.values(states).flatMap((state) => (state.kind === "ok" ? state.summary.sessions : []));
}
