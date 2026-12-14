import "./desktop.css";

import { AppIcon } from "@mos/ui/components/app-icon";
import { Dock, DockItem, DockSeparator } from "@mos/ui/components/dock";
import { useEffect, useRef, useState } from "react";

import { useApps, type MatrixApp } from "../apps/registry";
import { ShortcutsSheet } from "../keyboard/shortcuts-sheet";
import { useKeyboard } from "../keyboard/use-keyboard";
import { openSettingsPage } from "../settings/state";
import { TerminalKeys } from "../terminal/keys";
import { desktopAppById, desktopApps, useDesktopChat } from "./desktop-apps";
import { DesktopGrid } from "./desktop-grid";
import { desktopKeys, matchesDesktopKey } from "./desktop-keys";
import { DesktopWindow } from "./desktop-window";
import { useDesktopItems } from "./item-actions";
import { Launcher } from "./launcher";
import { TopBar } from "./top-bar";
import { wallpaperUrl } from "./wallpaper";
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
  const apps = desktopApps(useApps());
  const state = useWindows();
  const { surface, area } = useSurfaceArea();
  const startChat = useDesktopChat();
  const [launcher, setLauncher] = useState(false);
  const [hiddenWindows, hideWindows] = useState(false);
  const top = topWindowId(state);
  const toggleWindows = () => hideWindows((hidden) => !hidden);
  const minimized = state.windows.filter((record) => record.minimized);

  const bringForward = () => {
    setLauncher(false);
    hideWindows(false);
  };

  const start = (app: MatrixApp) => (app.id === "chat" ? startChat() : openApp(app));
  const showApp = (app: MatrixApp) => {
    bringForward();
    return start(app);
  };
  const model = useDesktopItems(apps, area ?? { width: 1280, height: 800 }, showApp);
  const open = (app: MatrixApp) => {
    if (showApp(app)) model.markOpened(app);
  };

  const openSettings = (wallpaper = false) => {
    const app = desktopAppById("settings");
    if (!app) return;
    openSettingsPage("appearance", wallpaper ? "wallpaper" : null);
    open(app);
  };
  const photo = wallpaperUrl(model.desktop.wallpaper);

  return (
    <div
      className="desktop-shell text-body text-foreground antialiased"
      onKeyDown={(event) => {
        if (!event.defaultPrevented && !event.repeat && matchesDesktopKey(event, desktopKeys.showDesktop)) {
          event.preventDefault();
          toggleWindows();
        }
      }}
    >
      <TopBar />

      <div ref={surface} className="desktop-surface" data-wallpaper={photo ? "" : undefined}>
        {photo ? <img alt="" src={photo} draggable={false} className="desktop-wallpaper" /> : null}
        {area ? (
          <DesktopGrid
            area={area}
            model={model}
            photo={photo !== undefined}
            actions={{
              newApp: () => {
                bringForward();
                const app = desktopAppById("chat");
                if (app && startChat(true)) model.markOpened(app);
              },
              wallpaper: () => openSettings(true),
              settings: () => openSettings(),
              files: () => {
                const app = desktopAppById("files");
                if (app) open(app);
              },
              hiddenWindows,
              showDesktop: toggleWindows,
            }}
          />
        ) : null}

        {area
          ? state.windows.map((record) => {
              const app = desktopAppById(record.appId);
              if (!app) return null;
              return (
                <DesktopWindow
                  key={record.id}
                  record={record}
                  app={app}
                  area={area}
                  focused={record.id === top && !launcher && !hiddenWindows}
                  hidden={hiddenWindows}
                  layer={state.order.indexOf(record.id) + 1}
                />
              );
            })
          : null}

        {launcher ? (
          <Launcher
            apps={apps}
            onOpen={open}
            onClose={() => setLauncher(false)}
            showOnDesktop={model.restoreShortcut}
            trashed={model.desktop.icons.filter((item) => item.trashed).map(({ id }) => id)}
          />
        ) : null}

        <div className="desktop-dock">
          <Dock>
            <DockItem
              label="Launcher"
              icon={<AppIcon name="launcher" />}
              pressed={launcher}
              onSelect={() => setLauncher((current) => !current)}
            />
            <DockSeparator />
            {apps
              .filter(
                (app) =>
                  ["files", "chat", "terminal", "settings"].includes(app.id) ||
                  state.windows.some((record) => record.appId === app.id),
              )
              .map((app) => (
                <DockItem
                  key={app.id}
                  label={app.name}
                  icon={app.icon}
                  running={state.windows.some((record) => record.appId === app.id)}
                  onSelect={() => {
                    bringForward();
                    if (launchApp(app, () => start(app))) model.markOpened(app);
                  }}
                />
              ))}
            {minimized.length > 0 ? <DockSeparator /> : null}
            {minimized.map((record) => {
              const app = desktopAppById(record.appId);
              return app ? (
                <DockItem
                  key={record.id}
                  label={`${app.name}, minimized`}
                  icon={app.icon}
                  onSelect={() => {
                    bringForward();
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
