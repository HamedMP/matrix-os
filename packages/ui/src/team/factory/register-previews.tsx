import { CalendarClock, Zap } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { registerStudioCommand, registerTabSurface } from "../../studio/registry/registries.js";
import type { StudioHost } from "../../studio/registry/studio-host.js";
import { FactoryTriggers } from "./FactoryTriggers.js";
import { FactoryRun } from "./FactoryRun.js";
import { FactoryQueue } from "./FactoryQueue.js";

export function registerFactoryPreviews(host: StudioHost, flag: string) {
  const path = "__factory-preview__";
  const triggersPath = "__triggers-preview__";
  const runPath = "__factory-run-preview__";
  function openRun(ticketId: string) {
    host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: runPath, params: { ticketId } }, { title: ticketId + " · factory run" });
  }
  return [
    registerTabSurface({ id: "builtin:" + triggersPath, kind: "builtin", path: triggersPath, title: "Triggers", icon: CalendarClock, flag, component: () => <FactoryTriggers /> }),
    registerStudioCommand({ id: "team.triggers.preview", group: "Team", title: "Preview Triggers", keywords: ["tickets", "schedule"], icon: CalendarClock, flag,
      run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: triggersPath }, { title: "Triggers" }) }),
    registerTabSurface({ id: "builtin:" + runPath, kind: "builtin", path: runPath, title: "Factory run", icon: Zap, flag,
      component: ({ tabRef }) => <FactoryRun ticketId={tabRef.kind === "builtin" ? String(tabRef.params?.ticketId ?? "") : ""} /> }),
    registerTabSurface({ id: "builtin:" + path, kind: "builtin", path, title: "Factory", icon: Zap, flag, component: () => <FactoryQueue onOpenRun={openRun} /> }),
    registerStudioCommand({ id: "team.factory.preview", group: "Team", title: "Preview Factory", keywords: ["queue", "dispatch"], icon: Zap, flag,
      run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path }, { title: "Factory" }) }),
  ];
}
