import { DesktopContextMenu } from "@mos/ui/components/desktop-context-menu";
import { DesktopIcon } from "@mos/ui/components/desktop-icon";
import { LauncherSearch } from "@mos/ui/components/launcher-search";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { Monitor } from "lucide-react";

import type { MatrixApp } from "../apps/registry";
import { animateWindowIn, animateWindowOut } from "./motion";

type LauncherProps = {
  readonly apps: readonly MatrixApp[];
  readonly onOpen: (app: MatrixApp) => void;
  readonly onClose: () => void;
  readonly showOnDesktop: (app: MatrixApp) => void;
  readonly trashed: readonly string[];
};

const arrows: Readonly<Record<string, "left" | "right" | "up" | "down">> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

const columnsOf = (tiles: readonly HTMLButtonElement[]) => {
  const top = tiles[0]?.offsetTop;
  return Math.max(1, tiles.filter((tile) => tile.offsetTop === top).length);
};

export const Launcher = ({ apps, onOpen, onClose, showOnDesktop, trashed }: LauncherProps) => {
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);
  const needle = query.trim().toLowerCase();
  const matches = apps.filter((app) => app.name.toLowerCase().includes(needle));

  useLayoutEffect(() => {
    search.current?.focus({ preventScroll: true });
    if (panel.current) void animateWindowIn(panel.current, "50% 100%");
  }, []);

  const close = async () => {
    if (!panel.current || leaving.current) return;
    leaving.current = true;
    await animateWindowOut(panel.current, "50% 100%");
    onClose();
  };

  const open = (app: MatrixApp) => {
    onClose();
    onOpen(app);
  };

  const tiles = () => [...(grid.current?.querySelectorAll("button") ?? [])];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    const direction = arrows[event.key];
    if (!direction) return;
    const list = tiles();
    const index = list.findIndex((tile) => tile === document.activeElement);
    if (index === -1) {
      if (direction !== "down") return;
      event.preventDefault();
      list[0]?.focus();
      return;
    }
    event.preventDefault();
    const columns = columnsOf(list);
    const step = { left: -1, right: 1, up: -columns, down: columns }[direction];
    const target = index + step;
    if (target < 0) search.current?.focus();
    else list[Math.min(target, list.length - 1)]?.focus();
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const first = matches[0];
    if (event.key !== "Enter" || !first) return;
    event.preventDefault();
    open(first);
  };

  const onBackdrop = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget || event.target === grid.current) void close();
  };

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Launcher"
      onKeyDown={onKeyDown}
      onClick={onBackdrop}
      className="desktop-launcher flex flex-col items-center px-6 pt-7"
    >
      <div className="w-full max-w-175">
        <LauncherSearch
          ref={search}
          label="Search apps"
          value={query}
          onValueChange={setQuery}
          onKeyDown={onSearchKey}
        />
      </div>
      {matches.length === 0 ? (
        <p className="mt-4 text-small text-muted-foreground">No apps match “{query.trim()}”.</p>
      ) : null}
      <div ref={grid} className="mt-5 flex w-full max-w-264 flex-wrap justify-center">
        {matches.map((app) => {
          const tile = <DesktopIcon size="launcher" label={app.name} icon={app.icon} onOpen={() => open(app)} />;
          return trashed.includes(`app:${app.id}`) ? (
            <div
              key={app.id}
              onKeyDown={(event) => {
                if (event.key === "Insert") {
                  event.preventDefault();
                  showOnDesktop(app);
                }
              }}
            >
              <DesktopContextMenu
                groups={[
                  [
                    {
                      id: "show-on-desktop",
                      label: "Show on Desktop",
                      shortcut: "Ins",
                      icon: <Monitor />,
                      onSelect: () => showOnDesktop(app),
                    },
                  ],
                ]}
              >
                {tile}
              </DesktopContextMenu>
            </div>
          ) : (
            <div key={app.id}>{tile}</div>
          );
        })}
      </div>
    </div>
  );
};
