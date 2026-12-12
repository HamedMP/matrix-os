import { useMemo } from "react";
import { CalendarClock } from "lucide-react";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import type { ScheduleRun } from "@matrix-os/contracts/schedules";
import { computerBindingKey, useComputerBinding, type ComputerBinding } from "../computers/computer-binding.js";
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
  restoreInDocument?: boolean;
}

function BoundSchedules({ binding, host, onBack }: { binding: ComputerBinding; host: StudioHost; onBack: () => void }) {
  const { computerId, kind, target } = binding;
  const primary = target.runtimeSlot === "primary";
  const { name } = useComputerIdentityDetails(computerId, kind === "local-node" ? "This computer" : primary ? "Cloud computer" : "Selected computer");
  const gateway = useMemo(() => createBoundScheduleGateway(binding), [binding]);
  const client = useMemo(() => createLiveScheduleClient({ gateway, machineId: target.machineId, computer: {
    computerId, label: name, kind: kind === "local-node" ? "local" : primary ? "matrix" : "owned",
    online: true, alwaysOn: kind === "hosted",
  } }), [computerId, gateway, kind, name, primary, target.machineId]);
  const canOpenRun = (run: ScheduleRun) => !binding.signal.aborted && run.computer.computerId === computerId && Boolean(run.chatId);
  return <SchedulesPage client={client} canCreate={false} onBack={onBack} canOpenRun={canOpenRun} onOpenRun={(run) => {
    if (run.chatId && canOpenRun(run)) host.openTab({ kind: "chat", computerId, chatId: run.chatId }, { title: run.scheduleName });
  }} />;
}

export function registerSchedulesStudio(host: StudioHost, options: SchedulesStudioOptions): () => void {
  const open = () => {
    const ref: StudioTabRef = { kind: "builtin", computerId: options.selectedComputerId(), path: SCHEDULES_PATH };
    host.openTab(ref, { title: "Schedules" });
  };

  function SchedulesTab({ active, tabRef, tabId, onBack }: TabSurfaceProps) {
    const state = useComputerBinding();
    if (!active || tabRef.kind !== "builtin") return null;
    const back = onBack ?? (() => options.closeTab(tabId));
    const computerId = options.restoreInDocument && tabRef.computerId === "local" ? options.selectedComputerId() : tabRef.computerId;
    if (state.status === "bound" && state.binding.computerId === computerId && !state.binding.signal.aborted) {
      return <BoundSchedules key={computerBindingKey(state.binding)} binding={state.binding} host={host} onBack={back} />;
    }
    const message = state.status === "bound" ? "Select this schedule’s computer to view its schedules."
      : state.status === "connecting" ? "Connecting to the selected computer…" : "Connect this computer to view its schedules.";
    return <div className="st-full-page sch-page">
      <SchedulePageHeader title="Schedules" onBack={back} />
      <p className="sch-none" role="status">{message}</p>
    </div>;
  }

  const undo = [
    registerRailItem({ id: "schedules", label: "Schedules", icon: CalendarClock, flag: SCHEDULES_FLAG, onSelect: open }),
    registerTabSurface({ id: `builtin:${SCHEDULES_PATH}`, kind: "builtin", path: SCHEDULES_PATH, title: "Schedules", icon: CalendarClock, railId: "schedules", page: true, flag: SCHEDULES_FLAG, component: SchedulesTab }),
    registerStudioCommand({ id: "schedules.open", title: "Open Schedules", group: "Studio", icon: CalendarClock, flag: SCHEDULES_FLAG,
      keywords: ["schedules", "cron", "routines", "automations", "runs"], run: open }),
  ];
  return () => { for (const remove of undo.reverse()) remove(); };
}
