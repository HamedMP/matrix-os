import "./shell.css";

import { currentHost } from "@mos/client/host";
import { IconButton } from "@mos/ui/components/icon-button";
import { ResizeHandle } from "@mos/ui/components/resize-handle";
import { WindowCloseDot } from "@mos/ui/components/window-close-dot";
import { cn } from "@mos/ui/lib/utils";
import { Outlet, useRouter } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, FolderOpen, Layers, LayoutGrid, PanelLeft, Settings } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { AppsSearchContext } from "../apps/shell";
import { ModeSwitcher } from "../desktop/mode-switcher";
import { goToPlace, useCurrentPlace } from "../keyboard/navigation";
import { currentPlaces, openPlace } from "../keyboard/places";
import { ShortcutsSheet } from "../keyboard/shortcuts-sheet";
import { lastFilesPath } from "../files/paths";
import { useKeyboard } from "../keyboard/use-keyboard";
import { Finder } from "../library/finder";
import { placeView } from "../library/place-view";
import { TerminalKeys } from "../terminal/keys";
import { useWorld } from "../world";
import { PlaceBar } from "./place-bar";
import { Sidebar } from "./sidebar";
import {
  setSidebarWidth,
  sidebarWidthLimits,
  toggleSidebar,
  useSidebarCollapsed,
  useSidebarWidth,
} from "./sidebar-state";
import { StatusBar } from "./status-bar";

const host = currentHost();
const nativeMacFrame = host.kind === "desktop" && host.platform === "darwin";

const ExpandedBrand = () => {
  const router = useRouter();
  return (
    <>
      <ModeSwitcher trigger="brand" />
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
  const sidebarWidth = useSidebarWidth();
  const shellRef = useRef<HTMLDivElement>(null);
  const appsSearch = useRef<HTMLInputElement>(null);
  const [resizing, setResizing] = useState(false);
  useKeyboard(appsSearch);
  const current = useCurrentPlace();
  const onSettings = current?.kind === "settings";
  const onFiles = current?.kind === "files" || current?.kind === "file";
  const onApps = current?.kind === "apps" || current?.kind === "installed-app";
  const currentExists = current !== undefined && placeView(current, world) !== undefined;

  useEffect(() => {
    if (current && currentExists) openPlace(current);
  }, [current, currentExists]);

  return (
    <div
      ref={shellRef}
      className="window-shell text-body text-foreground antialiased"
      data-collapsed={collapsed ? "" : undefined}
      data-resizing={resizing ? "" : undefined}
      style={{ "--shell-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <header
        className={cn(
          "shell-brand flex items-center gap-2 app-drag",
          collapsed ? "justify-center" : nativeMacFrame ? "pr-2 pl-19" : "pr-2 pl-2",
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
          active={!onSettings && !onFiles && !onApps}
          tooltipSide="right"
          onClick={() => void router.navigate({ to: onApps ? "/computers" : "/" })}
        />
        <IconButton
          label="Files"
          icon={<FolderOpen />}
          active={onFiles}
          tooltipSide="right"
          onClick={() => void router.navigate({ to: "/files", search: { path: lastFilesPath() } })}
        />
        <IconButton
          label="Apps"
          icon={<LayoutGrid />}
          active={onApps}
          tooltipSide="right"
          onClick={() => {
            if (current?.kind === "apps") return;
            const tab = currentPlaces().find((place) => place.kind === "apps");
            void goToPlace(
              router,
              tab ?? {
                kind: "apps",
                search: current?.kind === "installed-app" ? { computerId: current.computerId } : {},
              },
            );
          }}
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

      <div className="shell-resizer flex">
        <ResizeHandle
          label="Resize sidebar"
          value={sidebarWidth}
          min={sidebarWidthLimits.min}
          max={sidebarWidthLimits.max}
          onPreview={(next) => shellRef.current?.style.setProperty("--shell-sidebar-width", `${next}px`)}
          onCommit={setSidebarWidth}
          onReset={() => setSidebarWidth(sidebarWidthLimits.initial)}
          onResizingChange={setResizing}
        />
      </div>

      <AppsSearchContext value={appsSearch}>
        <div className="shell-sidebar flex" inert={collapsed}>
          <Sidebar />
        </div>

        <main className="shell-workspace flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background">
          <PlaceBar current={current} collapsed={collapsed} />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </div>
        </main>
      </AppsSearchContext>

      {onApps ? <Finder /> : null}

      <div className="shell-status">
        <StatusBar />
      </div>
      <ShortcutsSheet />
      <TerminalKeys />
    </div>
  );
};
