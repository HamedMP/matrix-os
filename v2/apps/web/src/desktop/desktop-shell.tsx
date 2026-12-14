import "./desktop.css";

import { currentHost } from "@mos/client/host";
import { DesktopIcon } from "@mos/ui/components/desktop-icon";
import { Dock, DockItem, DockSeparator } from "@mos/ui/components/dock";
import { MatrixMark } from "@mos/ui/components/matrix-mark";
import { cn } from "@mos/ui/lib/utils";
import { useEffect, useRef, useState } from "react";

import { appById, useApps } from "../apps/registry";
import { ShortcutsSheet } from "../keyboard/shortcuts-sheet";
import { useKeyboard } from "../keyboard/use-keyboard";
import { DesktopWindow } from "./desktop-window";
import { ModeSwitcher } from "./mode-switcher";
import { launchApp, openApp, restoreWindow, setDesktopArea, topWindowId, useWindows, type Area } from "./windows";

const host = currentHost();
const nativeMacFrame = host.kind === "desktop" && host.platform === "darwin";

const useSurfaceArea = () => {
  const surface = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Area | null>(null);
  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = { width: Math.round(entry.contentRect.width), height: Math.round(entry.contentRect.height) };
      setDesktopArea(next);
      setArea(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { surface, area };
};

export const DesktopShell = () => {
  useKeyboard();
  const apps = useApps();
  const state = useWindows();
  const { surface, area } = useSurfaceArea();
  const top = topWindowId(state);
  const minimized = state.windows.filter((record) => record.minimized);

  return (
    <div className="desktop-shell text-body text-foreground antialiased">
      <header
        className={cn(
          "flex h-titlebar shrink-0 items-center gap-2.5 border-b border-border bg-chrome pr-3 app-drag",
          nativeMacFrame ? "pl-23" : "pl-3.5",
        )}
      >
        <span className="flex items-center gap-2.5 font-semibold">
          <MatrixMark />
          Matrix
        </span>
        <ModeSwitcher trigger="chip" />
      </header>

      <div ref={surface} className="desktop-surface">
        <div className="absolute top-5 left-5 flex flex-col gap-3.5">
          {apps.map((app) => (
            <DesktopIcon key={app.id} label={app.name} icon={app.icon} onOpen={() => openApp(app)} />
          ))}
        </div>

        {area
          ? state.windows.map((record) => {
              const app = appById(record.appId);
              if (!app) return null;
              return (
                <DesktopWindow
                  key={record.id}
                  record={record}
                  app={app}
                  area={area}
                  focused={record.id === top}
                  layer={state.order.indexOf(record.id) + 1}
                />
              );
            })
          : null}

        <div className="desktop-dock">
          <Dock>
            {apps.map((app) => (
              <DockItem
                key={app.id}
                label={app.name}
                icon={app.icon}
                running={state.windows.some((record) => record.appId === app.id)}
                onSelect={() => launchApp(app)}
              />
            ))}
            {minimized.length > 0 ? <DockSeparator /> : null}
            {minimized.map((record) => {
              const app = appById(record.appId);
              return app ? (
                <DockItem
                  key={record.id}
                  label={`${app.name}, minimized`}
                  icon={app.icon}
                  onSelect={() => restoreWindow(record.id)}
                />
              ) : null;
            })}
          </Dock>
        </div>
      </div>
      <ShortcutsSheet />
    </div>
  );
};
