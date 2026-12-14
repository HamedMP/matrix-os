import type { ComputerId } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchField } from "@mos/ui/components/search-field";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useMatchRoute, useRouter } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";

import { computerIcon, computerMeta, computerStatus } from "../labels";
import { Finder, setFinderOpen } from "../library/finder";
import { ProjectsSection, SpacesSection } from "../library/sidebar-sections";
import { FilesSidebar } from "../files/files-sidebar";
import { useWorld } from "../world";
import { useBindings } from "../keyboard/keymap";
import { SettingsSidebar } from "../settings/settings-sidebar";
import { QuickStarts } from "../terminal/sidebar-footer";
import { TerminalTabsSection } from "../terminal/tabs-section";

type SectionId = "computers" | "projects" | "spaces";

export const Sidebar = ({ activeComputerId }: { activeComputerId: ComputerId | undefined }) => {
  const matchRoute = useMatchRoute();
  if (matchRoute({ to: "/settings" }) !== false) return <SettingsSidebar />;
  if (matchRoute({ to: "/files" }) !== false || matchRoute({ to: "/file" }) !== false) return <FilesSidebar />;
  return <LibrarySidebar activeComputerId={activeComputerId} />;
};

const LibrarySidebar = ({ activeComputerId }: { activeComputerId: ComputerId | undefined }) => {
  const router = useRouter();
  const world = useWorld();
  const bindings = useBindings();
  const [closed, setClosed] = useState<readonly SectionId[]>([]);
  const toggle = (id: SectionId) =>
    setClosed((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const isOpen = (id: SectionId) => !closed.includes(id);

  return (
    <nav
      aria-label="Library"
      className="flex w-full flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-2 pt-0.5 pb-2"
    >
      <div className="pb-2" data-finder-anchor="">
        <SearchField placeholder="Search Studio" shortcut="⌘K" onOpen={() => setFinderOpen(true)} />
      </div>
      <SectionHeader
        label="Computers"
        count={world.computers.length}
        expanded={isOpen("computers")}
        onToggle={() => toggle("computers")}
        hint="⌥C"
        actions={
          <IconButton
            size="sm"
            label="Add computer"
            icon={<Plus />}
            onClick={() => void router.navigate({ to: "/computers/add" })}
          />
        }
      />
      {isOpen("computers")
        ? world.computers.map((computer, index) => (
            <SidebarRow
              key={computer.id}
              icon={computerIcon(computer)}
              label={computer.name}
              selected={computer.id === activeComputerId}
              render={<Link to="/computers/$computerId" params={{ computerId: computer.id }} />}
              meta={
                <>
                  <span className="contents hints-computer:hidden">
                    <StatusDot status={computerStatus(computer)} />
                    {computerMeta(computer)}
                  </span>
                  {index < 9 ? (
                    <span className="hidden hints-computer:contents">
                      <Kbd>{`${bindings.computer}${index + 1}`}</Kbd>
                    </span>
                  ) : null}
                </>
              }
            />
          ))
        : null}

      <ProjectsSection expanded={isOpen("projects")} onToggle={() => toggle("projects")} />
      <SpacesSection expanded={isOpen("spaces")} onToggle={() => toggle("spaces")} />
      <TerminalTabsSection />
      <span className="flex-1" />
      <QuickStarts />
      <Finder />
    </nav>
  );
};
