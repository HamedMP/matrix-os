import "./shell.css";

import { currentHost } from "@mos/client/host";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { WindowCloseDot } from "@mos/ui/components/window-close-dot";
import { cn } from "@mos/ui/lib/utils";
import { Outlet, useMatchRoute, useParams, useRouter } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Layers, PanelLeft, Settings } from "lucide-react";

import { computerIcon } from "../labels";
import { useWorld } from "../world";
import { Sidebar } from "./sidebar";
import { toggleSidebar, useSidebarCollapsed } from "./sidebar-state";
import { useCommands } from "./use-commands";
import { StatusBar } from "./status-bar";

const host = currentHost();
const nativeMacFrame = host.kind === "desktop" && host.platform === "darwin";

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
  const router = useRouter();
  const collapsed = useSidebarCollapsed();
  const { computerId } = useParams({ strict: false });
  const activeComputer = world.computers.find((computer) => computer.id === computerId);
  useCommands();
  const onSettings = useMatchRoute()({ to: "/settings" }) !== false;

  return (
    <div className="window-shell text-body text-foreground antialiased" data-collapsed={collapsed ? "" : undefined}>
      <header
        className={cn(
          "shell-brand flex items-center gap-2 app-drag",
          collapsed ? "justify-center" : nativeMacFrame ? "pr-2 pl-21" : "pr-2 pl-3.5",
        )}
      >
        {collapsed ? (
          nativeMacFrame ? (
            <WindowCloseDot onClose={() => window.matrixDesktop?.closeWindow()} />
          ) : null
        ) : (
          <ExpandedBrand />
        )}
      </header>

      <nav aria-label="Views" className="shell-rail flex flex-col items-center gap-2 pt-1 pb-2">
        <IconButton
          label="Library"
          icon={<Layers />}
          active={!onSettings}
          tooltipSide="right"
          onClick={() => void router.navigate({ to: "/" })}
        />
        <span className="flex-1" />
        <IconButton
          label="Settings ⌘,"
          icon={<Settings />}
          active={onSettings}
          tooltipSide="right"
          onClick={() => void router.navigate({ to: "/settings" })}
        />
      </nav>

      <div className="shell-sidebar flex" inert={collapsed}>
        <Sidebar activeComputerId={activeComputer?.id} />
      </div>

      <main className="shell-workspace flex min-w-0 flex-col overflow-hidden rounded-t-lg border border-b-0 border-border bg-background">
        <div role="tablist" aria-label="Places" className="flex h-10 shrink-0 items-center gap-1.5 px-2 app-drag">
          {collapsed ? (
            <span className="app-no-drag">
              <IconButton label="Show sidebar ⌘B" icon={<PanelLeft />} onClick={toggleSidebar} />
            </span>
          ) : null}
          <span className="app-no-drag">
            {onSettings ? (
              <PlaceTab icon={<Settings />} label="Settings" active onSelect={() => undefined} />
            ) : activeComputer ? (
              <PlaceTab
                icon={computerIcon(activeComputer)}
                label={activeComputer.name}
                active
                onSelect={() => undefined}
              />
            ) : null}
          </span>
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
