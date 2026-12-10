import type { TaskRow, TaskSource } from "./data";

/** FIXTURE (dev builds only, `?fixture=figma`): Tasks 3e.5 `3045:9368`. */
export const FIXTURE_SOURCES: TaskSource[] = [
  { id: "linear-ENG", kind: "linear", label: "Linear · ENG" },
  { id: "github-matrix-os", kind: "github", label: "GitHub · matrix-os" },
];

export const FIXTURE_TASKS: TaskRow[] = [
  { id: "t1", sourceId: "linear-ENG", key: "ENG-742", title: "Search terminal output across machines", project: "matrix-os", state: "In progress", agent: { agent: "claude", status: "working" } },
  { id: "t2", sourceId: "linear-ENG", key: "ENG-733", title: "Desktop first run without an account", project: "matrix-os", state: "Todo", agent: null },
  { id: "t3", sourceId: "linear-ENG", key: "ENG-732", title: "Studio view and Desktop UI polish", project: "matrix-os", state: "In progress", agent: { agent: "codex", status: "needs-you" } },
  { id: "t4", sourceId: "github-matrix-os", key: "#3761", title: "Sidebar rows lose status after reconnect", project: "matrix-os", state: "Open", agent: null },
  { id: "t5", sourceId: "linear-ENG", key: "ENG-724", title: "Kiki: pantry sync on mobile", project: "kiki", state: "Backlog", agent: null },
];
