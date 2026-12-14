import { currentHost } from "@mos/client/host";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { cn } from "@mos/ui/lib/utils";
import { Outlet, useParams } from "@tanstack/react-router";
import {
  AppWindow,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Ellipsis,
  FlaskConical,
  Globe,
  Layers,
  LayoutGrid,
  ListTree,
  PanelLeft,
  Plus,
  Settings,
  Users,
} from "lucide-react";
import { useState } from "react";

import { computerIcon } from "../labels";
import { useWorld } from "../world";
import { Sidebar } from "./sidebar";
import { StatusBar } from "./status-bar";

const host = currentHost();
const leavesRoomForTrafficLights = host.kind === "desktop" && host.platform === "darwin";

const railItems = [
  { label: "Library", icon: <Layers /> },
  { label: "People", icon: <Users /> },
  { label: "Agents", icon: <FlaskConical /> },
  { label: "Browser", icon: <Globe /> },
  { label: "Schedule", icon: <Calendar /> },
  { label: "Apps", icon: <LayoutGrid /> },
  { label: "More", icon: <Ellipsis /> },
] as const;

export const WindowShell = () => {
  const world = useWorld();
  const { computerId } = useParams({ strict: false });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const activeComputer = world.computers.find((computer) => computer.id === computerId);

  return (
    <div className="flex h-dvh flex-col bg-chrome text-body text-foreground antialiased">
      <div className="flex min-h-0 flex-1">
        <div className="flex shrink-0 flex-col">
          <header
            className={cn(
              "flex h-titlebar items-center gap-2 pr-2 app-drag",
              leavesRoomForTrafficLights ? "pl-18.5" : "pl-3.5",
            )}
          >
            <span className="font-semibold">Matrix</span>
            <span className="flex-1" />
            <span className="flex items-center gap-1 app-no-drag">
              <IconButton size="sm" label="Back" icon={<ChevronLeft />} />
              <IconButton size="sm" label="Forward" icon={<ChevronRight />} />
              <IconButton
                size="sm"
                label="Toggle sidebar"
                icon={<PanelLeft />}
                active={sidebarOpen}
                onClick={() => setSidebarOpen((open) => !open)}
              />
            </span>
          </header>
          <div className="flex min-h-0 flex-1">
            <nav aria-label="Views" className="flex w-rail flex-col items-center gap-2 pt-1 pb-2">
              {railItems.map((item, index) => (
                <IconButton
                  key={item.label}
                  label={item.label}
                  icon={item.icon}
                  active={index === 0}
                  tooltipSide="right"
                />
              ))}
              <span className="flex-1" />
              <IconButton label="Settings" icon={<Settings />} tooltipSide="right" />
            </nav>
            {sidebarOpen ? <Sidebar activeComputerId={activeComputer?.id} /> : null}
          </div>
        </div>
        <main className="mt-1.5 mr-1.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-t-lg border border-b-0 border-border bg-background">
          <div role="tablist" aria-label="Places" className="flex h-10 shrink-0 items-center gap-1.5 px-2">
            {activeComputer ? (
              <PlaceTab
                icon={computerIcon(activeComputer)}
                label={activeComputer.name}
                active
                onSelect={() => undefined}
                onClose={() => undefined}
              />
            ) : null}
            <IconButton label="New place" icon={<Plus />} />
            <span className="flex-1" />
            <IconButton label="Single view" icon={<AppWindow />} active />
            <IconButton label="List view" icon={<ListTree />} />
            <IconButton label="Split view" icon={<Columns2 />} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </div>
        </main>
      </div>
      <StatusBar />
    </div>
  );
};
