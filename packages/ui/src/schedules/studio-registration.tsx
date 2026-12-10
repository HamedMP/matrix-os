import { useEffect, useSyncExternalStore } from "react";
import { CalendarClock, ListTodo } from "lucide-react";
import type { ScheduleClient, ScheduleRun } from "@matrix-os/contracts/schedules";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { Task, TaskClient } from "@matrix-os/contracts/tasks";
import { registerCreateAction, registerRailItem, registerStudioCommand, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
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

/** Numbered New schedule requests: `pending` is the newest one no Schedules page has answered yet, or 0. */
function createNewRequests() {
  let latest = 0;
  let answered = 0;
  const listeners = new Set<() => void>();
  return {
    request() { latest += 1; for (const listener of listeners) listener(); },
    pending: () => (latest > answered ? latest : 0),
    answer(request: number) { answered = Math.max(answered, request); },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/**
 * Studio Schedules (Figma 3e.1–3e.4) and Tasks (3e.5) in both hosts: the Schedules rail item after Brain, the
 * Tasks rail item under "Not pinned" (D66), the New… menu's New schedule (L7.1), and their full pages (`page: true`,
 * like Agents) on their own rails (D68). A run or task opens its chat when it has one, otherwise Matrix Chat.
 * Returns one function that removes them.
 */
export function registerSchedulesStudio(host: StudioHost, options: SchedulesStudioOptions): () => void {
  const computerId = options.computerId ?? (() => STUDIO_LOCAL_COMPUTER_ID);
  const builtin = (path: string): StudioTabRef => ({ kind: "builtin", computerId: computerId(), path });
  const openChat = (chatId: string | null | undefined, title: string) => {
    if (chatId) host.openTab({ kind: "chat", computerId: computerId(), chatId }, { title });
    else host.openTab(builtin(CHAT_PATH), { title: "Chat" });
  };

  // New… › New schedule: each pick is one numbered request the Schedules page answers once with its dialog,
  // whether the page is already open or opens because of it; reopening the page later does not repeat it.
  const newRequests = createNewRequests();
  const newSchedule = () => {
    newRequests.request();
    host.openTab(builtin(SCHEDULES_PATH), { title: "Schedules" });
  };

  // Full pages (page: true): the host hides the sidebar and tab strip and passes onBack ("Back to app").
  const back = (tabId: string, onBack: (() => void) | undefined) => () => (onBack ? onBack() : options.closeTab(tabId));
  function SchedulesTab({ tabId, onBack }: TabSurfaceProps) {
    const pending = useSyncExternalStore(newRequests.subscribe, newRequests.pending);
    useEffect(() => { if (pending) newRequests.answer(pending); }, [pending]);
    return <SchedulesPage client={options.schedules} newRequest={pending} onBack={back(tabId, onBack)} onOpenRun={(run: ScheduleRun) => openChat(run.chatId, run.scheduleName)} />;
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
  // Figma L7.1: New schedule sits in the New… menu's last group, after New doc / New sheet, before New folder.
  undo.push(registerCreateAction({ id: "schedules.new", label: "New schedule", icon: CalendarClock, group: "file", order: 80, flag: SCHEDULES_FLAG, run: newSchedule }));
  // The palette reaches both pages, including Tasks while it is unpinned (D66).
  undo.push(
    registerStudioCommand({ id: "schedules.open", title: "Open Schedules", group: "Studio", icon: CalendarClock, flag: SCHEDULES_FLAG,
      keywords: ["schedules", "cron", "routines", "automations", "runs"], run: () => host.openTab(builtin(SCHEDULES_PATH), { title: "Schedules" }) }),
    registerStudioCommand({ id: "tasks.open", title: "Open Tasks", group: "Studio", icon: ListTodo, flag: TASKS_FLAG,
      keywords: ["tasks", "linear", "github", "issues", "assigned"], run: () => host.openTab(builtin(TASKS_PATH), { title: "Tasks" }) }),
  );
  return () => { for (const remove of undo.reverse()) remove(); };
}
