import { CalendarClock, ListTodo } from "lucide-react";
import type { ScheduleClient, ScheduleRun } from "@matrix-os/contracts/schedules";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { Task, TaskClient } from "@matrix-os/contracts/tasks";
import { registerRailItem, registerStudioCommand, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { TasksPage } from "../tasks/TasksPage.js";
import { SchedulesPage } from "./SchedulesPage.js";

/** Owner flags; the Studio host hides every entry whose flag resolves off. */
export const SCHEDULES_FLAG = "studio_v2_schedules";
export const TASKS_FLAG = "studio_v2_tasks";
export const SCHEDULES_PATH = "__schedules__";
export const TASKS_PATH = "__tasks__";
const CHAT_PATH = "__chat__";

export interface SchedulesStudioOptions {
  schedules: ScheduleClient;
  tasks: TaskClient;
  /** Closes a tab by its id (Back to app). */
  closeTab: (tabId: string) => void;
  /** The computer the pages open on; the local computer by default. */
  computerId?: () => string;
}

/**
 * Studio Schedules (Figma 3e.1–3e.4) and Tasks (3e.5) in both hosts: the Schedules rail item after Brain, the
 * Tasks rail item under "Not pinned" (D66), and their full pages (`page: true`, like Agents) on their own rails (D68).
 * A run or task opens its chat when it has one, otherwise Matrix Chat. Returns one function that removes them.
 */
export function registerSchedulesStudio(host: StudioHost, options: SchedulesStudioOptions): () => void {
  const computerId = options.computerId ?? (() => STUDIO_LOCAL_COMPUTER_ID);
  const builtin = (path: string): StudioTabRef => ({ kind: "builtin", computerId: computerId(), path });
  const openChat = (chatId: string | null | undefined, title: string) => {
    if (chatId) host.openTab({ kind: "chat", computerId: computerId(), chatId }, { title });
    else host.openTab(builtin(CHAT_PATH), { title: "Chat" });
  };

  // Full pages (page: true): the host hides the sidebar and tab strip and passes onBack ("Back to app").
  const back = (tabId: string, onBack: (() => void) | undefined) => () => (onBack ? onBack() : options.closeTab(tabId));
  function SchedulesTab({ tabId, onBack }: TabSurfaceProps) {
    return <SchedulesPage client={options.schedules} onBack={back(tabId, onBack)} onOpenRun={(run: ScheduleRun) => openChat(run.chatId, run.scheduleName)} />;
  }
  function TasksTab({ tabId, onBack }: TabSurfaceProps) {
    return <TasksPage client={options.tasks} onBack={back(tabId, onBack)} onOpen={(task: Task) => openChat(task.chatId, task.title)} onConnectSource={() => host.openSettings("integrations")} />;
  }

  const undo = [
    registerRailItem({ id: "schedules", label: "Schedules", icon: CalendarClock, flag: SCHEDULES_FLAG, onSelect: () => host.openTab(builtin(SCHEDULES_PATH), { title: "Schedules" }) }),
    registerTabSurface({ id: `builtin:${SCHEDULES_PATH}`, kind: "builtin", path: SCHEDULES_PATH, title: "Schedules", icon: CalendarClock, railId: "schedules", page: true, flag: SCHEDULES_FLAG, component: SchedulesTab }),
    registerRailItem({ id: "tasks", label: "Tasks", icon: ListTodo, flag: TASKS_FLAG, defaultHidden: true, onSelect: () => host.openTab(builtin(TASKS_PATH), { title: "Tasks" }) }),
    registerTabSurface({ id: `builtin:${TASKS_PATH}`, kind: "builtin", path: TASKS_PATH, title: "Tasks", icon: ListTodo, railId: "tasks", page: true, flag: TASKS_FLAG, component: TasksTab }),
  ];
  // The palette reaches both pages, including Tasks while it is unpinned (D66).
  undo.push(
    registerStudioCommand({ id: "schedules.open", title: "Open Schedules", group: "Studio", icon: CalendarClock, flag: SCHEDULES_FLAG,
      keywords: ["schedules", "cron", "routines", "automations", "runs"], run: () => host.openTab(builtin(SCHEDULES_PATH), { title: "Schedules" }) }),
    registerStudioCommand({ id: "tasks.open", title: "Open Tasks", group: "Studio", icon: ListTodo, flag: TASKS_FLAG,
      keywords: ["tasks", "linear", "github", "issues", "assigned"], run: () => host.openTab(builtin(TASKS_PATH), { title: "Tasks" }) }),
  );
  return () => { for (const remove of undo.reverse()) remove(); };
}
