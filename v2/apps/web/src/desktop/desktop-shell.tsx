import "./desktop.css";

import { AppIcon } from "@mos/ui/components/app-icon";
import { DesktopIcon } from "@mos/ui/components/desktop-icon";
import { Dock, DockItem, DockSeparator } from "@mos/ui/components/dock";
import { useEffect, useRef, useState } from "react";

import { appById, useApps } from "../apps/registry";
import { ShortcutsSheet } from "../keyboard/shortcuts-sheet";
import { useKeyboard } from "../keyboard/use-keyboard";
import { TerminalKeys } from "../terminal/keys";
import { DesktopWindow } from "./desktop-window";
import { Launcher } from "./launcher";
import { TopBar } from "./top-bar";
import { launchApp, openApp, restoreWindow, setDesktopArea, topWindowId, useWindows, type Area } from "./windows";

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
  const [launcher, setLauncher] = useState(false);
  const top = topWindowId(state);
  const minimized = state.windows.filter((record) => record.minimized);

  return (
    <div className="desktop-shell text-body text-foreground antialiased">
      <TopBar />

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
                  focused={record.id === top && !launcher}
                  layer={state.order.indexOf(record.id) + 1}
                />
              );
            })
          : null}

        {launcher ? <Launcher apps={apps} onOpen={openApp} onClose={() => setLauncher(false)} /> : null}

        <div className="desktop-dock">
          <Dock>
            <DockItem
              label="Launcher"
              icon={<AppIcon name="launcher" />}
              pressed={launcher}
              onSelect={() => setLauncher((open) => !open)}
            />
            {apps.map((app) => (
              <DockItem
                key={app.id}
                label={app.name}
                icon={app.icon}
                running={state.windows.some((record) => record.appId === app.id)}
                onSelect={() => {
                  setLauncher(false);
                  launchApp(app);
                }}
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
                  onSelect={() => {
                    setLauncher(false);
                    restoreWindow(record.id);
                  }}
                />
              ) : null;
            })}
          </Dock>
        </div>
      </div>
      <ShortcutsSheet />
      <TerminalKeys />
    </div>
  );
};
