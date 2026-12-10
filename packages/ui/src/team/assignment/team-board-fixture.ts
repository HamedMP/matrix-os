import type { StudioStatusKind } from "../../studio/icon-map.js";
import type { PillTone } from "../../studio/primitives/primitive-model.js";

export const boardColumns = [
  { id: "backlog", label: "Backlog" },
  { id: "progress", label: "In progress" },
  { id: "review", label: "In review" },
  { id: "done", label: "Done" },
] as const;

export interface BoardAssignee {
  id: string;
  name: string;
  initials: string;
  harness?: "claude" | "codex";
  mark?: "pool";
}

export interface BoardTicket {
  id: string;
  title: string;
  column: (typeof boardColumns)[number]["id"];
  assignee?: BoardAssignee;
  priority?: "P1" | "P2";
  badge?: { label: string; tone: PillTone };
}

const sara = { id: "sara", name: "Sara K.", initials: "SK" };
const amin = { id: "amin", name: "Amin", initials: "A" };
const ana = { id: "ana", name: "Ana P.", initials: "AP" };
const claude = { id: "claude", name: "Claude on build-server", initials: "C", harness: "claude" } as const;
const codex = { id: "codex", name: "Codex on Main computer", initials: "X", harness: "codex" } as const;
const pool = { id: "pool", name: "Team pool worker", initials: "P", mark: "pool" } as const;

export const boardAssigneeGroups = [
  { id: "people", label: "People", options: [
    { ...sara, availability: "1 active" }, { ...amin, availability: "2 active" }, { ...ana, availability: "away" },
  ] },
  { id: "agents", label: "Agents", options: [
    { ...claude, availability: "free slot" }, { ...codex, availability: "5h 61%" }, { ...pool, availability: "2 of 8 busy" },
  ] },
] as const;

export const boardTickets: readonly BoardTicket[] = [
  { id: "ENG-820", title: "Show add-on credit in Billing", column: "backlog", priority: "P2" },
  { id: "ENG-818", title: "Fleet inbox: sync seen state", column: "backlog" },
  { id: "ENG-816", title: "Mobile: quota bars in Settings", column: "backlog", assignee: ana, badge: { label: "Todo", tone: "neutral" } },
  { id: "ENG-812", title: "Dark-mode toggle in Appearance", column: "progress", assignee: { ...claude, name: "build" }, badge: { label: "Working", tone: "working" } },
  { id: "ENG-815", title: "Swarm list keyboard navigation", column: "progress", priority: "P1" },
  { id: "ENG-809", title: "Binary frames on the terminal socket", column: "progress", assignee: amin },
  { id: "ENG-811", title: "Terminal reconnect job", column: "progress", assignee: { ...codex, name: "Main" } },
  { id: "ENG-807", title: "Ship card for factory runs", column: "review", assignee: { ...pool, name: "pool", harness: "claude" }, badge: { label: "5/5 · PR #214", tone: "done" } },
  { id: "ENG-804", title: "Terminal search across machines", column: "review", assignee: sara, badge: { label: "PR #4061", tone: "info" } },
  { id: "ENG-801", title: "Limit-hit switch dialog", column: "done", assignee: { ...codex, name: "Main" }, badge: { label: "Merged", tone: "done" } },
  { id: "ENG-799", title: "Master chat scopes", column: "done", assignee: { id: "me", name: "You", initials: "ME" }, badge: { label: "Merged", tone: "done" } },
];

export const boardActivity: readonly { assignee: BoardAssignee; label: string; detail: string; status: StudioStatusKind }[] = [
  { assignee: sara, label: "Sara K.", detail: "ENG-804 · reviewing in Files", status: "working" },
  { assignee: amin, label: "Amin", detail: "ENG-809 · terminal on Main computer", status: "working" },
  { assignee: ana, label: "Ana P.", detail: "away · back 14:00", status: "idle" },
  { assignee: claude, label: "claude · build-server", detail: "ENG-812 · running visual check", status: "working" },
  { assignee: codex, label: "codex · Main computer", detail: "ENG-811 · waiting for Amin", status: "needs-you" },
  { assignee: { ...pool, harness: "claude" }, label: "claude · team pool", detail: "ENG-807 · ship card ready", status: "done" },
];

export function boardAudience(assignee: BoardAssignee | undefined) {
  if (!assignee) return null;
  return assignee.harness || assignee.mark ? "agents" : "people";
}
