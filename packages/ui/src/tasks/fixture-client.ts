import { TaskListSchema, TaskSchema, TaskSourceListSchema, type Task, type TaskClient } from "@matrix-os/contracts/tasks";

/**
 * swarm-stub: Tasks producers (Linear/GitHub integrations and the WS-4 agent run API). Until they land,
 * the dev build serves the Figma 3e.5 content from here, validated through the shared schemas.
 * `none` has no connected sources.
 */
const SOURCES = TaskSourceListSchema.parse({ items: [
  { id: "linear-eng", kind: "linear", label: "Linear · ENG" },
  { id: "github-matrix-os", kind: "github", label: "GitHub · matrix-os" },
] });

const TASKS: Task[] = TaskListSchema.parse({ items: [
  { id: "ENG-742", sourceId: "linear-eng", key: "ENG-742", title: "Search terminal output across machines", project: "matrix-os", state: "In progress", agent: { agent: "claude", status: "working" } },
  { id: "ENG-733", sourceId: "linear-eng", key: "ENG-733", title: "Desktop first run without an account", project: "matrix-os", state: "Todo", agent: null },
  { id: "ENG-732", sourceId: "linear-eng", key: "ENG-732", title: "Studio view and Desktop UI polish", project: "matrix-os", state: "In progress", agent: { agent: "codex", status: "needs-you" } },
  { id: "gh-3761", sourceId: "github-matrix-os", key: "#3761", title: "Sidebar rows lose status after reconnect", project: "matrix-os", state: "Open", agent: null },
  { id: "ENG-724", sourceId: "linear-eng", key: "ENG-724", title: "Kiki: pantry sync on mobile", project: "kiki", state: "Backlog", agent: null },
] }).items;

export function createFixtureTaskClient(dataset: "assigned" | "none" = "assigned"): TaskClient {
  const tasks = new Map((dataset === "assigned" ? TASKS : []).map((t) => [t.id, t]));
  return {
    async sources() { return dataset === "assigned" ? SOURCES : { items: [] }; },
    async list() { return TaskListSchema.parse({ items: [...tasks.values()] }); },
    async startAgent(taskId) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("not_found");
      const started = TaskSchema.parse({ ...task, agent: { agent: "claude", status: "working" } });
      tasks.set(taskId, started);
      return started;
    },
  };
}
