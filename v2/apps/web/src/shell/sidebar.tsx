import type { ComputerId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchField } from "@mos/ui/components/search-field";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Folder, Layers, List, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";

import { computerIcon, computerMeta, computerStatus, sessionIcon, spaceIcon } from "../labels";
import { useWorld } from "../world";

type SectionId = "computers" | "projects" | "spaces" | "tabs";

const SectionActions = ({ label }: { label: string }) => (
  <span className="flex items-center gap-0.5">
    <IconButton size="sm" label={`Open ${label}`} icon={<ArrowUpRight />} />
    <IconButton size="sm" label={`New in ${label}`} icon={<Plus />} />
  </span>
);

const Meta = ({ dot, children }: { dot?: Parameters<typeof StatusDot>[0]["status"]; children: ReactNode }) => (
  <>
    {dot === undefined ? null : <StatusDot status={dot} />}
    {children}
  </>
);

export const Sidebar = ({ activeComputerId }: { activeComputerId: ComputerId | undefined }) => {
  const world = useWorld();
  const [collapsed, setCollapsed] = useState<readonly SectionId[]>([]);
  const toggle = (id: SectionId) =>
    setCollapsed((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const isOpen = (id: SectionId) => !collapsed.includes(id);
  const running = world.sessions.filter((session) => session.status === "working").length;
  const activeComputer = world.computers.find((computer) => computer.id === activeComputerId);
  const openTabs = world.openTabs.flatMap((id) => world.sessions.filter((session) => session.id === id));

  return (
    <nav aria-label="Library" className="flex w-sidebar shrink-0 flex-col gap-0.5 overflow-y-auto px-2 pt-0.5 pb-2">
      <SearchField placeholder="Search Studio" shortcut="⌘K" onOpen={() => undefined} />
      <SidebarRow icon={<List />} label="All sessions" meta={world.sessions.length} />

      <SectionHeader
        label="Computers"
        count={world.computers.length}
        expanded={isOpen("computers")}
        onToggle={() => toggle("computers")}
        actions={<SectionActions label="Computers" />}
      />
      {isOpen("computers") ? (
        <>
          <SidebarRow icon={<Layers />} label="All computers" meta={`${running} running`} />
          {world.computers.map((computer) => (
            <SidebarRow
              key={computer.id}
              icon={computerIcon(computer)}
              label={computer.name}
              selected={computer.id === activeComputerId}
              render={<Link to="/computers/$computerId" params={{ computerId: computer.id }} />}
              meta={<Meta dot={computerStatus(computer)}>{computerMeta(computer)}</Meta>}
            />
          ))}
        </>
      ) : null}

      <SectionHeader
        label="Projects"
        count={world.projects.length}
        expanded={isOpen("projects")}
        onToggle={() => toggle("projects")}
        actions={<SectionActions label="Projects" />}
      />
      {isOpen("projects")
        ? world.projects.map((project) => (
            <SidebarRow
              key={project.id}
              icon={<Folder />}
              label={project.name}
              meta={world.sessions.filter((session) => session.projectId === project.id).length}
            />
          ))
        : null}

      <SectionHeader
        label="Spaces"
        count={world.spaces.length}
        expanded={isOpen("spaces")}
        onToggle={() => toggle("spaces")}
        actions={<SectionActions label="Spaces" />}
      />
      {isOpen("spaces")
        ? world.spaces.map((space) => (
            <SidebarRow key={space.id} icon={spaceIcon(space)} label={space.name} meta={space.tabCount} />
          ))
        : null}

      {activeComputer ? (
        <>
          <SectionHeader
            label={`Tabs · ${activeComputer.name}`}
            count={openTabs.length}
            expanded={isOpen("tabs")}
            onToggle={() => toggle("tabs")}
            actions={<SectionActions label="Tabs" />}
          />
          {isOpen("tabs")
            ? openTabs.map((session) => (
                <SidebarRow
                  key={session.id}
                  icon={sessionIcon(session)}
                  label={session.title}
                  meta={<Meta dot="done">Main</Meta>}
                />
              ))
            : null}
        </>
      ) : null}

      <div className="mt-auto flex items-center gap-1 pt-2">
        <Button variant="ghost" size="sm">
          New chat
        </Button>
        <Kbd>⌘N</Kbd>
        <Button variant="ghost" size="sm">
          New terminal
        </Button>
        <Kbd>⌘T</Kbd>
      </div>
    </nav>
  );
};
