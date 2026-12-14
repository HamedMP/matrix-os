import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Folder } from "lucide-react";
import { useState } from "react";

import { ComputerPicker, FilesScope } from "./computer";
import { computerOf, homePath, rememberFilesPath } from "./paths";
import { useFilePlaces } from "./places";

type SectionId = "favorites" | "projects";

export const FilesSidebar = () => {
  const search: { path?: string } = useSearch({ strict: false });
  const path = search.path ?? homePath;
  return (
    <FilesScope value={computerOf(path)}>
      <Sidebar path={path} />
    </FilesScope>
  );
};

const Sidebar = ({ path }: { readonly path: string }) => {
  const navigate = useNavigate();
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
      <ComputerPicker path={path} onOpen={open} />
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
