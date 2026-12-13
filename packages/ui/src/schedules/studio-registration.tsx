import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CalendarClock } from "lucide-react";
import { encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { CronRunListResponseSchema, type ScheduleRun } from "@matrix-os/contracts/schedules";
import { computerBindingKey, useComputerBinding, type ComputerBinding, type ComputerBindingState } from "../computers/computer-binding.js";
import { registerRailItem, registerStudioCommand, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { createBoundScheduleGateway } from "./bound-schedule-gateway.js";
import { createLiveScheduleClient } from "./live-client.js";
import { SchedulePageHeader } from "./SchedulePageHeader.js";
import { SchedulesPage } from "./SchedulesPage.js";

export const SCHEDULES_FLAG = "studio_v2_schedules";
export const SCHEDULES_PATH = "__schedules__";

export interface SchedulesStudioOptions {
  selectedComputerId: () => string | null;
  closeTab: (tabId: string) => void;
  /** Web's persisted path acquires its scope from the first verified document binding. */
  useRestoredBinding?: () => ComputerBindingState;
  useBinding?: (computerId: string, active: boolean) => ComputerBindingState;
  supportsRunChat?: (binding: ComputerBinding) => boolean;
}

function ScheduleStatus({ message, onBack }: { message: string; onBack: () => void }) {
  return <div className="st-full-page sch-page">
    <SchedulePageHeader title="Schedules" onBack={onBack} />
    <p className="sch-none" role="status">{message}</p>
  </div>;
}

function ScheduleBindingStatus({ state, onBack }: { state: ComputerBindingState; onBack: () => void }) {
  const message = state.status === "bound" ? "Select this schedule’s computer to view its schedules."
    : state.status === "connecting" ? "Connecting to the selected computer…" : "Connect this computer to view its schedules.";
  return <ScheduleStatus message={message} onBack={onBack} />;
}

function BoundSchedules({ binding, host, onBack, supportsRunChat }: {
  binding: ComputerBinding; host: StudioHost; onBack: () => void; supportsRunChat?: SchedulesStudioOptions["supportsRunChat"];
}) {
  const { computerId, kind, target } = binding;
  const primary = target.runtimeSlot === "primary";
  const name = kind === "local-node" ? "This computer" : primary ? "Cloud computer" : "Selected computer";
  const gateway = useMemo(() => createBoundScheduleGateway(binding), [binding]);
  const client = useMemo(() => createLiveScheduleClient({ gateway, machineId: target.machineId, computer: {
    computerId, label: name, kind: kind === "local-node" ? "local" : primary ? "matrix" : "owned",
    online: true, alwaysOn: kind === "hosted",
  } }), [computerId, gateway, kind, name, primary, target.machineId]);
  const { signal } = gateway;
  const subscribe = useCallback((listener: () => void) => {
    signal.addEventListener("abort", listener, { once: true });
    return () => signal.removeEventListener("abort", listener);
  }, [signal]);
  const retired = useSyncExternalStore(subscribe, () => signal.aborted, () => false);
  const occurrence = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    occurrence.current = lifetime;
    return () => { lifetime.abort(); occurrence.current = null; };
  }, []);
  const leave = () => {
    occurrence.current?.abort();
    onBack();
  };
  const canOpenRun = (run: ScheduleRun) => !signal.aborted && run.computer.computerId === computerId
    && Boolean(run.chatId) && supportsRunChat?.(binding) !== false;
  async function openRun(run: ScheduleRun) {
    const opening = occurrence.current?.signal;
    if (!opening || opening.aborted || !run.chatId || !canOpenRun(run)) return;
    if (!run.scheduleId.startsWith("rt_")) {
      try {
        const { runs } = CronRunListResponseSchema.parse(await gateway.cronRuns(run.scheduleId, opening));
        if (!runs.some((current) => current.scheduleId === run.scheduleId && current.runId === run.runId && current.chatId === run.chatId)) return;
      } catch (error: unknown) {
        if (!opening.aborted && !signal.aborted) console.warn("[schedules] Run unavailable:", error instanceof Error ? error.name : "UnknownError");
        return;
      }
    }
    if (!opening.aborted && canOpenRun(run)) host.openTab({ kind: "chat", computerId, chatId: run.chatId }, { title: run.scheduleName });
  }
  if (retired) return <ScheduleStatus message="This computer connection changed. Reconnect to load Schedules." onBack={leave} />;
  return <SchedulesPage client={client} onBack={leave} canOpenRun={canOpenRun} onOpenRun={(run) => { void openRun(run); }} />;
}

interface RestoredSchedulesWindow {
  scope: { tabId: string; target: string } | null;
}

function RestoredSchedules({ tabId, active, onBack, state, restoredWindow, host, supportsRunChat }: {
  tabId: string; active: boolean; onBack: () => void; state: ComputerBindingState;
  restoredWindow: RestoredSchedulesWindow; host: StudioHost; supportsRunChat?: SchedulesStudioOptions["supportsRunChat"];
}) {
  const binding = state.status === "bound" && !state.binding.signal.aborted ? state.binding : null;
  const target = binding ? encodeChatExpectedTargetHeader(binding.target) : null;
  const [pinnedTarget, setPinnedTarget] = useState(() => {
    const scope = restoredWindow.scope;
    return scope?.tabId === tabId ? scope.target : null;
  });
  if (target && !pinnedTarget) setPinnedTarget(target);
  useLayoutEffect(() => {
    if (pinnedTarget) restoredWindow.scope = { tabId, target: pinnedTarget };
  }, [restoredWindow, tabId, pinnedTarget]);

  if (!active) return null;
  if (!binding) return <ScheduleBindingStatus state={state} onBack={onBack} />;
  if (target !== pinnedTarget) {
    return <ScheduleStatus message="This computer connection changed. Open Schedules again." onBack={onBack} />;
  }
  return <BoundSchedules key={computerBindingKey(binding)} binding={binding} host={host} onBack={onBack} supportsRunChat={supportsRunChat} />;
}

export function registerSchedulesStudio(host: StudioHost, options: SchedulesStudioOptions): () => void {
  const useBinding = options.useBinding ?? useComputerBinding;
  const useRestoredBinding = options.useRestoredBinding ?? useComputerBinding;
  // Web keeps one Schedules window per path. Its pin survives a Studio remount while the window stays open.
  const restoredWindow: RestoredSchedulesWindow = { scope: null };
  const open = () => {
    const computerId = options.selectedComputerId();
    if (!computerId) return;
    const ref: StudioTabRef = { kind: "builtin", computerId, path: SCHEDULES_PATH };
    host.openTab(ref, { title: "Schedules" });
  };

  function RestoredSchedulesTab({ tabId, active, onBack }: { tabId: string; active: boolean; onBack: () => void }) {
    const state = useRestoredBinding();
    return <RestoredSchedules tabId={tabId} active={active} onBack={onBack} state={state}
      restoredWindow={restoredWindow} host={host} supportsRunChat={options.supportsRunChat} />;
  }

  function SelectedSchedulesTab({ computerId, active, onBack }: { computerId: string; active: boolean; onBack: () => void }) {
    const state = useBinding(computerId, active && Boolean(computerId));
    if (!active || !computerId) return null;
    if (state.status === "bound" && state.binding.computerId === computerId && !state.binding.signal.aborted) {
      return <BoundSchedules key={computerBindingKey(state.binding)} binding={state.binding} host={host} onBack={onBack} supportsRunChat={options.supportsRunChat} />;
    }
    return <ScheduleBindingStatus state={state} onBack={onBack} />;
  }

  function SchedulesTab({ active, tabRef, tabId, onBack }: TabSurfaceProps) {
    const computerId = tabRef.kind === "builtin" ? tabRef.computerId : "";
    const back = onBack ?? (() => options.closeTab(tabId));
    return computerId === "local" && options.useRestoredBinding
      ? <RestoredSchedulesTab key={tabId} tabId={tabId} active={active} onBack={back} />
      : <SelectedSchedulesTab computerId={computerId} active={active} onBack={back} />;
  }

  const undo = [
    registerRailItem({ id: "schedules", label: "Schedules", icon: CalendarClock, flag: SCHEDULES_FLAG, onSelect: open }),
    registerTabSurface({ id: `builtin:${SCHEDULES_PATH}`, kind: "builtin", path: SCHEDULES_PATH, title: "Schedules", icon: CalendarClock, railId: "schedules", page: true, flag: SCHEDULES_FLAG, component: SchedulesTab }),
    registerStudioCommand({ id: "schedules.open", title: "Open Schedules", group: "Studio", icon: CalendarClock, flag: SCHEDULES_FLAG,
      keywords: ["schedules", "cron", "routines", "automations", "runs"], run: open }),
  ];
  return () => { for (const remove of undo.reverse()) remove(); };
}
