import "./shell.css";

import { currentHost } from "@mos/client/host";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { WindowCloseDot } from "@mos/ui/components/window-close-dot";
import { cn } from "@mos/ui/lib/utils";
import { Outlet, useParams, useRouter } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Layers, PanelLeft, Settings } from "lucide-react";
import { useEffect } from "react";

import { markKeyboardInput } from "../input-modality";
import { computerIcon } from "../labels";
import { useWorld } from "../world";
import { Sidebar } from "./sidebar";
import { syncSidebarWithWindow, toggleSidebar, useSidebarCollapsed } from "./sidebar-state";
import { StatusBar } from "./status-bar";

const host = currentHost();
const nativeMacFrame = host.kind === "desktop" && host.platform === "darwin";

const useSidebarShortcut = () =>
  useEffect(() => {
    const desktop = window.matrixDesktop;
    if (desktop) {
      syncSidebarWithWindow();
      return desktop.onCommand((command) => {
        if (command !== "toggle-sidebar") return;
        markKeyboardInput();
        toggleSidebar();
      });
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.code !== "KeyB") return;
      event.preventDefault();
      if (!event.repeat) toggleSidebar();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

const CollapsedBrand = () =>
  nativeMacFrame ? (
    <WindowCloseDot onClose={() => window.matrixDesktop?.closeWindow()} />
  ) : (
    <span className="app-no-drag">
      <IconButton size="sm" label="Show sidebar ⌘B" icon={<PanelLeft />} onClick={toggleSidebar} />
    </span>
  );

const ExpandedBrand = () => {
  const router = useRouter();
  return (
    <>
      <span className="font-semibold">Matrix</span>
      <span className="flex-1" />
      <span className="flex items-center gap-1 app-no-drag">
        <IconButton size="sm" label="Back" icon={<ChevronLeft />} onClick={() => router.history.back()} />
        <IconButton size="sm" label="Forward" icon={<ChevronRight />} onClick={() => router.history.forward()} />
        <IconButton size="sm" label="Hide sidebar ⌘B" icon={<PanelLeft />} active onClick={toggleSidebar} />
      </span>
    </>
  );
};

export const WindowShell = () => {
  const world = useWorld();
  const collapsed = useSidebarCollapsed();
  const { computerId } = useParams({ strict: false });
  const activeComputer = world.computers.find((computer) => computer.id === computerId);
  useSidebarShortcut();

  return (
    <div className="window-shell text-body text-foreground antialiased" data-collapsed={collapsed ? "" : undefined}>
      <header
        className={cn(
          "shell-brand flex items-center gap-2 app-drag",
          collapsed ? "justify-center" : nativeMacFrame ? "pr-2 pl-21" : "pr-2 pl-3.5",
        )}
      >
        {collapsed ? <CollapsedBrand /> : <ExpandedBrand />}
      </header>

      <nav aria-label="Views" className="shell-rail flex flex-col items-center gap-2 pt-1 pb-2">
        <IconButton label="Library" icon={<Layers />} active tooltipSide="right" />
        <span className="flex-1" />
        <IconButton label="Settings" icon={<Settings />} tooltipSide="right" />
      </nav>

      <div className="shell-sidebar flex" inert={collapsed}>
        <Sidebar activeComputerId={activeComputer?.id} />
      </div>

      <main className="shell-workspace flex min-w-0 flex-col overflow-hidden rounded-t-lg border border-b-0 border-border bg-background">
        <div role="tablist" aria-label="Places" className="flex h-10 shrink-0 items-center gap-1.5 px-2 app-drag">
          {activeComputer ? (
            <span className="app-no-drag">
              <PlaceTab
                icon={computerIcon(activeComputer)}
                label={activeComputer.name}
                active
                onSelect={() => undefined}
              />
            </span>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </div>
      </main>

      <div className="shell-status">
        <StatusBar />
      </div>
    </div>
  );
};
