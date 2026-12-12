import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { CalendarClock } from "lucide-react";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { CronRunListResponseSchema, type ScheduleRun } from "@matrix-os/contracts/schedules";
import { computerBindingKey, useComputerBinding, type ComputerBinding, type ComputerBindingState } from "../computers/computer-binding.js";
import { useComputerIdentityDetails } from "../studio/computers/computer-identity-store.js";
import { registerRailItem, registerStudioCommand, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { createBoundScheduleGateway } from "./bound-schedule-gateway.js";
import { createLiveScheduleClient } from "./live-client.js";
import { SchedulePageHeader } from "./SchedulePageHeader.js";
import { SchedulesPage } from "./SchedulesPage.js";

export const SCHEDULES_FLAG = "studio_v2_schedules";
export const SCHEDULES_PATH = "__schedules__";

export interface SchedulesStudioOptions {
  selectedComputerId: () => string;
  closeTab: (tabId: string) => void;
  /** Web's persisted path predates the in-memory Studio tab reference. */
  restoredComputerId?: () => string;
  useBinding?: (computerId: string, active: boolean) => ComputerBindingState;
  supportsRunChat?: (binding: ComputerBinding) => boolean;
}

function ScheduleStatus({ message, onBack }: { message: string; onBack: () => void }) {
  return <div className="st-full-page sch-page">
    <SchedulePageHeader title="Schedules" onBack={onBack} />
    <p className="sch-none" role="status">{message}</p>
  </div>;
}

function BoundSchedules({ binding, host, onBack, supportsRunChat }: {
  binding: ComputerBinding; host: StudioHost; onBack: () => void; supportsRunChat?: SchedulesStudioOptions["supportsRunChat"];
}) {
  const { computerId, kind, target } = binding;
  const primary = target.runtimeSlot === "primary";
  const { name } = useComputerIdentityDetails(computerId, kind === "local-node" ? "This computer" : primary ? "Cloud computer" : "Selected computer");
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
  return <SchedulesPage client={client} canCreate={false} onBack={leave} canOpenRun={canOpenRun} onOpenRun={(run) => { void openRun(run); }} />;
}

export function registerSchedulesStudio(host: StudioHost, options: SchedulesStudioOptions): () => void {
  const useBinding = options.useBinding ?? useComputerBinding;
  const open = () => {
    const ref: StudioTabRef = { kind: "builtin", computerId: options.selectedComputerId(), path: SCHEDULES_PATH };
    host.openTab(ref, { title: "Schedules" });
  };

  function SchedulesTab({ active, tabRef, tabId, onBack }: TabSurfaceProps) {
    const refComputer = tabRef.kind === "builtin" ? tabRef.computerId : "";
    const computerId = refComputer === "local" ? options.restoredComputerId?.() ?? refComputer : refComputer;
    const state = useBinding(computerId, active && Boolean(computerId));
    if (!active || !computerId) return null;
    const back = onBack ?? (() => options.closeTab(tabId));
    if (state.status === "bound" && state.binding.computerId === computerId && !state.binding.signal.aborted) {
      return <BoundSchedules key={computerBindingKey(state.binding)} binding={state.binding} host={host} onBack={back} supportsRunChat={options.supportsRunChat} />;
    }
    const message = state.status === "bound" ? "Select this schedule’s computer to view its schedules."
      : state.status === "connecting" ? "Connecting to the selected computer…" : "Connect this computer to view its schedules.";
    return <ScheduleStatus message={message} onBack={back} />;
  }

  const undo = [
    registerRailItem({ id: "schedules", label: "Schedules", icon: CalendarClock, flag: SCHEDULES_FLAG, onSelect: open }),
    registerTabSurface({ id: `builtin:${SCHEDULES_PATH}`, kind: "builtin", path: SCHEDULES_PATH, title: "Schedules", icon: CalendarClock, railId: "schedules", page: true, flag: SCHEDULES_FLAG, component: SchedulesTab }),
    registerStudioCommand({ id: "schedules.open", title: "Open Schedules", group: "Studio", icon: CalendarClock, flag: SCHEDULES_FLAG,
      keywords: ["schedules", "cron", "routines", "automations", "runs"], run: open }),
  ];
  return () => { for (const remove of undo.reverse()) remove(); };
}
