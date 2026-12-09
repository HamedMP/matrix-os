import { useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarClock, ChartColumn, House, ListTodo, RefreshCw } from "lucide-react";
import type { ScheduleClient, ScheduleRun } from "@matrix-os/contracts/schedules";
import type { SimpleModeClient } from "@matrix-os/contracts/simple-mode";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { Task, TaskClient } from "@matrix-os/contracts/tasks";
import { registerRailItem, registerSidebarPane, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { createFixtureScheduleClient } from "../schedules/fixture-client.js";
import { SchedulesPage } from "../schedules/SchedulesPage.js";
import { createFixtureTaskClient } from "../tasks/fixture-client.js";
import { TasksPage } from "../tasks/TasksPage.js";
import { createFixtureSimpleModeClient } from "./fixture-client.js";
import { SimpleAutomations } from "./SimpleAutomations.js";
import { SimpleHome } from "./SimpleHome.js";
import { SimpleResultView } from "./SimpleResultView.js";
import { SimpleSidebar, type SimplePage } from "./SimpleSidebar.js";

/** Owner flags; the Studio host hides every entry whose flag resolves off. */
export const SIMPLE_MODE_FLAG = "studio_v2_simple_mode";
export const SCHEDULES_FLAG = "studio_v2_schedules";
export const TASKS_FLAG = "studio_v2_tasks";

/** Built-in paths (`^__[a-z0-9-]+__$`). */
export const SIMPLE_PATHS = { home: "__simple-home__", automations: "__simple-automations__", result: "__simple-result__" } as const;
export const SCHEDULES_PATH = "__schedules__";
export const TASKS_PATH = "__tasks__";
const AGENTS_PATH = "__agents__";
const APPS_PATH = "__matrix-store__";
const CHAT_PATH = "__chat__";
const LATEST_RESULT_ID = "weekly-sales";

export interface SimpleModeStudioOptions {
  /** True when a Simple tab is already open; read from the host's own tab store. */
  hasSimpleTab: () => boolean;
  /** Closes a tab by its id (Back to app on the Schedules and Tasks pages). */
  closeTab: (tabId: string) => void;
  /** The computer the Simple pages open on; the local computer by default. */
  computerId?: () => string;
  /** WS-5's Chat composer for Simple Home; none until a host supplies it. */
  composer?: ReactNode;
  /** Ask Matrix (suggestion chips, described rules, follow-ups). Default: open Chat. */
  ask?: (text: string) => void;
  /** Producers replace the fixtures here (WS-4/WS-6, integrations). */
  clients?: { simple?: SimpleModeClient; automations?: ScheduleClient; schedules?: ScheduleClient; tasks?: TaskClient };
}

/**
 * Simple mode (spec 2799, Figma 52) and Studio Schedules / Tasks (Figma 3e) in both hosts, on WS-3's slot:
 * the Simple sidebar pane on the Studio rail, the Simple pages as built-in tabs of that rail, and the
 * Schedules and Tasks rail items with their full pages. Returns one function that removes everything.
 */
export function registerSimpleModeStudio(host: StudioHost, options: SimpleModeStudioOptions): () => void {
  const computerId = options.computerId ?? (() => STUDIO_LOCAL_COMPUTER_ID);
  const simple = options.clients?.simple ?? createFixtureSimpleModeClient();
  const automations = options.clients?.automations ?? createFixtureScheduleClient("simple");
  const schedules = options.clients?.schedules ?? createFixtureScheduleClient("studio");
  const tasks = options.clients?.tasks ?? createFixtureTaskClient();
  const builtin = (path: string, params?: Record<string, string>): StudioTabRef => ({ kind: "builtin", computerId: computerId(), path, ...(params ? { params } : {}) });
  const open = (path: string, title: string, params?: Record<string, string>) => host.openTab(builtin(path, params), { title });
  const ask = options.ask ?? (() => open(CHAT_PATH, "Chat"));
  const openAgents = () => open(AGENTS_PATH, "Agents");

  const openPage = (page: SimplePage) => {
    switch (page) {
      case "home": return open(SIMPLE_PATHS.home, "Home");
      case "automations": return open(SIMPLE_PATHS.automations, "Automations");
      case "results": return open(SIMPLE_PATHS.result, "Results", { resultId: LATEST_RESULT_ID });
      case "tasks": return open(TASKS_PATH, "Tasks");
      // 31.3 Approvals is WS-4's; until it lands, approvals live in the Agents inbox.
      case "approvals": return openAgents();
      case "apps": return open(APPS_PATH, "Apps");
    }
  };

  function SimplePane() {
    const [active, setActive] = useState<SimplePage>("home");
    const entered = useRef(false);
    useEffect(() => {
      // Entering Simple mode opens Home, unless a Simple tab is already open (reload in Simple mode).
      if (entered.current) return;
      entered.current = true;
      if (!options.hasSimpleTab()) open(SIMPLE_PATHS.home, "Home");
    }, []);
    return <SimpleSidebar client={simple} active={active} onOpen={(page) => { setActive(page); openPage(page); }} />;
  }
  function HomeTab() {
    return <SimpleHome client={simple} composer={options.composer ?? null} onSuggest={ask} onReview={() => openAgents()} />;
  }
  function AutomationsTab() {
    return <SimpleAutomations client={automations} onNew={() => ask("")} onDescribe={ask} />;
  }
  function ResultTab({ tabRef }: TabSurfaceProps) {
    const resultId = (tabRef.kind === "builtin" ? tabRef.params?.resultId : undefined) ?? LATEST_RESULT_ID;
    return <SimpleResultView client={simple} resultId={resultId} onFollowUp={() => ask("")} />;
  }
  function SchedulesTab({ tabId }: TabSurfaceProps) {
    return <SchedulesPage client={schedules} onBack={() => options.closeTab(tabId)} onOpenRun={(_run: ScheduleRun) => openAgents()} />;
  }
  function TasksTab({ tabId }: TabSurfaceProps) {
    return <TasksPage client={tasks} onBack={() => options.closeTab(tabId)} onOpen={(_task: Task) => openAgents()} onConnectSource={() => host.openSettings("integrations")} />;
  }

  const undo = [
    registerSidebarPane({ id: "simple", railId: "studio", mode: "simple", title: "Simple mode", flag: SIMPLE_MODE_FLAG, component: SimplePane }),
    registerTabSurface({ id: `builtin:${SIMPLE_PATHS.home}`, kind: "builtin", path: SIMPLE_PATHS.home, title: "Home", icon: House, railId: "studio", flag: SIMPLE_MODE_FLAG, component: HomeTab }),
    registerTabSurface({ id: `builtin:${SIMPLE_PATHS.automations}`, kind: "builtin", path: SIMPLE_PATHS.automations, title: "Automations", icon: RefreshCw, railId: "studio", flag: SIMPLE_MODE_FLAG, component: AutomationsTab }),
    registerTabSurface({ id: `builtin:${SIMPLE_PATHS.result}`, kind: "builtin", path: SIMPLE_PATHS.result, title: "Result", icon: ChartColumn, railId: "studio", flag: SIMPLE_MODE_FLAG, component: ResultTab }),
    registerRailItem({ id: "schedules", label: "Schedules", icon: CalendarClock, flag: SCHEDULES_FLAG, onSelect: () => open(SCHEDULES_PATH, "Schedules") }),
    registerTabSurface({ id: `builtin:${SCHEDULES_PATH}`, kind: "builtin", path: SCHEDULES_PATH, title: "Schedules", icon: CalendarClock, railId: "schedules", flag: SCHEDULES_FLAG, component: SchedulesTab }),
    registerRailItem({ id: "tasks", label: "Tasks", icon: ListTodo, flag: TASKS_FLAG, defaultHidden: true, onSelect: () => open(TASKS_PATH, "Tasks") }),
    registerTabSurface({ id: `builtin:${TASKS_PATH}`, kind: "builtin", path: TASKS_PATH, title: "Tasks", icon: ListTodo, railId: "tasks", flag: TASKS_FLAG, component: TasksTab }),
  ];
  return () => { for (const remove of undo.reverse()) remove(); };
}

/** For hosts: is this ref one of the Simple pages? */
export function isSimpleTabRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && (Object.values(SIMPLE_PATHS) as string[]).includes(ref.path);
}
