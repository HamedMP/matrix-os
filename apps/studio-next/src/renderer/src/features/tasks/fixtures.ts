/** FIXTURE (dev builds only, `?fixture=figma`): Tasks 3e.5 `3045:9368`. No computer serves assigned tasks yet. */
export interface TaskItem { id: string; ref: string; title: string; project: string; state: string; source: "linear" | "github"; agent: { harness: string; status: "working" | "needs-you" } | null }

export const FIXTURE_TASKS: TaskItem[] = [
  { id: "t1", ref: "ENG-742", title: "Search terminal output across machines", project: "matrix-os", state: "In progress", source: "linear", agent: { harness: "claude", status: "working" } },
  { id: "t2", ref: "ENG-733", title: "Desktop first run without an account", project: "matrix-os", state: "Todo", source: "linear", agent: null },
  { id: "t3", ref: "ENG-732", title: "Studio view and Desktop UI polish", project: "matrix-os", state: "In progress", source: "linear", agent: { harness: "codex", status: "needs-you" } },
  { id: "t4", ref: "#3761", title: "Sidebar rows lose status after reconnect", project: "matrix-os", state: "Open", source: "github", agent: null },
  { id: "t5", ref: "ENG-724", title: "Kiki: pantry sync on mobile", project: "kiki", state: "Backlog", source: "linear", agent: null },
];
