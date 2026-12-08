import { Copy, Layers, Monitor, PanelsTopLeft, RefreshCw, Server } from "lucide-react";
import { openComputer, registerSidebarRowMenu, registerStudioCommand, registerTabSurface, sidebarRowMenus, studioCommands, tabSurfaces } from "@matrix-os/ui/studio";
import { desktopComputersStore } from "../../stores/studio/computers";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { DesktopComputerTab } from "./DesktopComputerTab";
import { DesktopComputersPage } from "./DesktopComputersPage";

/** WS-3's Electron commands, computer surfaces and row actions. Idempotent. */
export function registerDesktopStudioBuiltins(): void {
  if (!studioCommands.get("studio.view-studio")) {
    registerStudioCommand({
      id: "studio.view-studio",
      title: "Switch to Studio",
      group: "Views",
      keywords: ["studio", "view"],
      icon: Layers,
      run: () => useStudioShell.getState().setView("studio"),
    });
  }
  if (!tabSurfaces.get("computers")) registerTabSurface({ id: "computers", kind: "builtin", path: "__computers__", title: "Computers", icon: Server, component: DesktopComputersPage });
  if (!tabSurfaces.get("computer")) registerTabSurface({ id: "computer", kind: "computer", title: "Computer", icon: Monitor, component: DesktopComputerTab });
  if (!sidebarRowMenus.get("computer.open")) {
    registerSidebarRowMenu({ id: "computer.open", rowKinds: ["computer"], group: "open", label: "Open in tab", icon: PanelsTopLeft, run: (ctx) => openComputer(ctx.id) });
  }
  if (!sidebarRowMenus.get("computer.reconnect")) {
    registerSidebarRowMenu({ id: "computer.reconnect", rowKinds: ["computer"], group: "edit", label: "Reconnect", icon: RefreshCw, run: (ctx) => desktopComputersStore.reconnect(ctx.id) });
  }
  if (!sidebarRowMenus.get("row.copy-name")) {
    registerSidebarRowMenu({ id: "row.copy-name", rowKinds: ["computer", "project", "session"], group: "share", label: "Copy name", icon: Copy, run: (ctx) => { void navigator.clipboard?.writeText(ctx.id).catch((error: unknown) => console.warn("[studio] copy failed:", error instanceof Error ? error.name : "UnknownError")); } });
  }
}
