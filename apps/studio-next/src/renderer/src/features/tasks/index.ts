import { ListChecks } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { TasksPage } from "./TasksPage";

/**
 * Tasks (3e.5 `3045:9368`): Linear and GitHub tickets assigned to you, with Start agent. A rail destination
 * that starts unpinned (Figma 91.1: under More › Customize the rail); `tasks.open` reaches it from ⌘K and the sidebar.
 */
export default defineFeature({
  id: "tasks",
  rail: { label: "Tasks", icon: ListChecks, order: 65, pinnedByDefault: false },
  home: TasksPage,
  takeover: true,
  commands: [{ id: "tasks.open", title: "Tasks", group: "Go to", run: (ctx) => ctx.setRail("tasks") }],
  newTab: [{ id: "tasks.new-tab", label: "Tasks", icon: ListChecks, order: 81, run: (ctx) => ctx.setRail("tasks") }],
});
