import "./shell.css";

import { currentHost } from "@mos/client/host";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { ResizeHandle } from "@mos/ui/components/resize-handle";
import { WindowCloseDot } from "@mos/ui/components/window-close-dot";
import { cn } from "@mos/ui/lib/utils";
import { Outlet, useMatchRoute, useParams, useRouter } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Layers, PanelLeft, Settings } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { ModeSwitcher } from "../desktop/mode-switcher";
import { goToPlace } from "../keyboard/navigation";
import { closePlace, openPlace, placeKey, usePlaces, type Place } from "../keyboard/places";
import { ShortcutsSheet } from "../keyboard/shortcuts-sheet";
import { useBindings } from "../keyboard/keymap";
import { useKeyboard } from "../keyboard/use-keyboard";
import { computerIcon } from "../labels";
import { useWorld } from "../world";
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
  const [resizing, setResizing] = useState(false);
  const { computerId } = useParams({ strict: false });
  const activeComputer = world.computers.find((computer) => computer.id === computerId);
  useKeyboard();
  const onSettings = useMatchRoute()({ to: "/settings" }) !== false;
  const places = usePlaces();
  const bindings = useBindings();
  const current: Place | undefined = onSettings
    ? { kind: "settings" }
    : activeComputer
      ? { kind: "computer", computerId: activeComputer.id }
      : undefined;
  const currentKey = current ? placeKey(current) : undefined;

  const activeComputerId = activeComputer?.id;
  useEffect(() => {
    if (onSettings) openPlace({ kind: "settings" });
    else if (activeComputerId) openPlace({ kind: "computer", computerId: activeComputerId });
  }, [onSettings, activeComputerId]);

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

      <div className="shell-sidebar flex" inert={collapsed}>
        <Sidebar activeComputerId={activeComputer?.id} />
      </div>

      <main className="shell-workspace flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background">
        <div role="tablist" aria-label="Places" className="flex h-10 shrink-0 items-center gap-1.5 px-2 app-drag">
          {collapsed ? (
            <span className="app-no-drag">
              <IconButton label="Show sidebar ⌘B" icon={<PanelLeft />} onClick={toggleSidebar} />
            </span>
          ) : null}
          {places.map((place, index) => {
            const key = placeKey(place);
            const computer =
              place.kind === "computer"
                ? world.computers.find((candidate) => candidate.id === place.computerId)
                : undefined;
            if (place.kind === "computer" && !computer) return null;
            return (
              <span key={key} className="app-no-drag">
                <PlaceTab
                  icon={computer ? computerIcon(computer) : <Settings />}
                  label={computer ? computer.name : "Settings"}
                  active={key === currentKey}
                  onSelect={() => void goToPlace(router, place)}
                  onClose={() => {
                    const next = closePlace(key);
                    if (key === currentKey && next) void goToPlace(router, next);
                  }}
                  {...(index < 9 ? { hint: `${bindings.place}${index + 1}` } : {})}
                />
              </span>
            );
          })}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </div>
      </main>

      <div className="shell-status">
        <StatusBar />
      </div>
      <ShortcutsSheet />
    </div>
  );
};
