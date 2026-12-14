import type { ComputerId } from "@mos/contracts";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchField } from "@mos/ui/components/search-field";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { useState } from "react";

import { computerIcon, computerMeta, computerStatus } from "../labels";
import { GoTo, setGoToOpen } from "../library/go-to";
import { ProjectsSection, SpacesSection } from "../library/sidebar-sections";
import { FilesSidebar } from "../files/files-sidebar";
import { useWorld } from "../world";
import { useBindings } from "../keyboard/keymap";
import { setSettingsScope, useSettingsScope } from "../settings-scope";

type SectionId = "computers" | "projects" | "spaces";

export const Sidebar = ({ activeComputerId }: { activeComputerId: ComputerId | undefined }) =>
  useMatchRoute()({ to: "/files" }) === false ? (
    <LibrarySidebar activeComputerId={activeComputerId} />
  ) : (
    <FilesSidebar />
  );

const LibrarySidebar = ({ activeComputerId }: { activeComputerId: ComputerId | undefined }) => {
  const world = useWorld();
  const bindings = useBindings();
  const onSettings = useMatchRoute()({ to: "/settings" }) !== false;
  const settingsScope = useSettingsScope();
  const [closed, setClosed] = useState<readonly SectionId[]>([]);
  const toggle = (id: SectionId) =>
    setClosed((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const isOpen = (id: SectionId) => !closed.includes(id);

  return (
    <nav aria-label="Library" className="flex w-full flex-col gap-0.5 overflow-y-auto px-2 pt-0.5 pb-2">
      <div className="pb-2">
        <SearchField placeholder="Search Studio" shortcut="⌘K" onOpen={() => setGoToOpen(true)} />
      </div>
      <SectionHeader
        label="Computers"
        count={world.computers.length}
        expanded={isOpen("computers")}
        onToggle={() => toggle("computers")}
      />
      {isOpen("computers")
        ? world.computers.map((computer, index) => (
            <SidebarRow
              key={computer.id}
              icon={computerIcon(computer)}
              label={computer.name}
              {...(onSettings
                ? {
                    selected: computer.id === settingsScope,
                    onClick: () => setSettingsScope(computer.id === settingsScope ? null : computer.id),
                  }
                : {
                    selected: computer.id === activeComputerId,
                    render: <Link to="/computers/$computerId" params={{ computerId: computer.id }} />,
                  })}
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
      <GoTo />
    </nav>
  );
};
