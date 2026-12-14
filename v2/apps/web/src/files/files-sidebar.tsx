import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Folder } from "lucide-react";
import { useState } from "react";

import { computerIcon, computerMeta, computerStatus } from "../labels";
import { useWorld } from "../world";
import { homePath, rememberFilesPath } from "./paths";
import { useFilePlaces } from "./places";

type SectionId = "computers" | "favorites" | "projects";

export const FilesSidebar = () => {
  const world = useWorld();
  const navigate = useNavigate();
  const search: { path?: string } = useSearch({ strict: false });
  const path = search.path ?? homePath;
  const { favorites, projects, selected } = useFilePlaces(path);
  const [closed, setClosed] = useState<readonly SectionId[]>([]);
  const toggle = (id: SectionId) =>
    setClosed((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const isOpen = (id: SectionId) => !closed.includes(id);
  const open = (next: string) => {
    rememberFilesPath(next);
    void navigate({ to: "/files", search: { path: next } });
  };

  return (
    <nav aria-label="Files" className="flex w-full flex-col gap-0.5 overflow-y-auto px-2 pt-0.5 pb-2">
      <SectionHeader
        label="Computers"
        count={world.computers.length}
        expanded={isOpen("computers")}
        onToggle={() => toggle("computers")}
      />
      {isOpen("computers")
        ? world.computers.map((computer) => (
            <SidebarRow
              key={computer.id}
              icon={computerIcon(computer)}
              label={computer.name}
              selected={computer.isThisComputer}
              disabled={!computer.isThisComputer}
              meta={
                <>
                  <StatusDot status={computerStatus(computer)} />
                  {computer.isThisComputer ? computerMeta(computer) : "Soon"}
                </>
              }
            />
          ))
        : null}
      <SectionHeader label="Favorites" expanded={isOpen("favorites")} onToggle={() => toggle("favorites")} />
      {isOpen("favorites")
        ? favorites.map((favorite) => (
            <SidebarRow
              key={favorite.path}
              icon={favorite.icon}
              label={favorite.label}
              selected={selected === favorite.path}
              onClick={() => open(favorite.path)}
            />
          ))
        : null}
      {projects.length > 0 ? (
        <>
          <SectionHeader
            label="Projects"
            count={projects.length}
            expanded={isOpen("projects")}
            onToggle={() => toggle("projects")}
          />
          {isOpen("projects")
            ? projects.map((project) => (
                <SidebarRow
                  key={project.id}
                  icon={<Folder />}
                  label={project.label}
                  selected={selected === project.path}
                  onClick={() => open(project.path)}
                />
              ))
            : null}
        </>
      ) : null}
    </nav>
  );
};
