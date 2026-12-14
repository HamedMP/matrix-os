import { projectsOn } from "@mos/client";
import { FileSidebar, FileSidebarHeading, FileSidebarRow } from "@mos/ui/components/file-sidebar";
import { Download, Folder, House, Monitor } from "lucide-react";
import type { ReactNode } from "react";

import { useWorld } from "../world";
import { ComputerPicker, useFileComputer } from "./computer";
import { computerOf, locatedPath, homePath } from "./paths";
import { useFileQuery, useFiles } from "./use-files";

type Favorite = { readonly path: string; readonly label: string; readonly icon: ReactNode };

const optional: readonly Favorite[] = [
  { path: "~/Desktop", label: "Desktop", icon: <Monitor /> },
  { path: "~/Downloads", label: "Downloads", icon: <Download /> },
];

const isUnder = (path: string, place: string) => path === place || path.startsWith(`${place}/`);

type FilesPlacesProps = {
  readonly path: string;
  readonly onOpen: (path: string) => void;
  readonly onComputer: (path: string) => void;
};

export const useFilePlaces = (path: string) => {
  const files = useFiles();
  const world = useWorld();
  const here = useFileComputer(path);
  const id = computerOf(path);
  const projects = here
    ? projectsOn(world, here.id).flatMap((project) => {
        const location = project.locations.find((candidate) => candidate.computerId === here.id);
        return location ? [{ id: project.id, label: project.name, path: locatedPath(id, location.path) }] : [];
      })
    : [];
  const existing = useFileQuery("favorites" + id + here?.reachability, async () => {
    const found = await Promise.all(optional.map((favorite) => files.stat({ path: favorite.path })));
    return {
      ok: true,
      value: optional.filter((_, index) => {
        const result = found[index];
        return result?.ok === true && result.value.kind === "folder";
      }),
    } as const;
  });
  const favorites = [
    { path: locatedPath(id, homePath), label: "Home", icon: <House /> },
    ...(existing.result?.ok
      ? existing.result.value.map((item) => ({ ...item, path: locatedPath(id, item.path) }))
      : []),
  ];
  const selected = [...favorites, ...projects]
    .filter((place) => isUnder(path, place.path))
    .reduce<string | null>(
      (best, place) => (best === null || place.path.length > best.length ? place.path : best),
      null,
    );

  return { favorites, projects, selected };
};

export const FilesPlaces = ({ path, onOpen, onComputer }: FilesPlacesProps) => {
  const { favorites, projects, selected } = useFilePlaces(path);
  return (
    <FileSidebar label="Places">
      <ComputerPicker path={path} onOpen={onComputer} />
      <FileSidebarHeading>Favorites</FileSidebarHeading>
      {favorites.map((favorite) => (
        <FileSidebarRow
          key={favorite.path}
          icon={favorite.icon}
          label={favorite.label}
          selected={selected === favorite.path}
          onClick={() => onOpen(favorite.path)}
        />
      ))}
      {projects.length === 0 ? null : (
        <>
          <FileSidebarHeading>Projects</FileSidebarHeading>
          {projects.map((project) => (
            <FileSidebarRow
              key={project.id}
              icon={<Folder />}
              label={project.label}
              selected={selected === project.path}
              onClick={() => onOpen(project.path)}
            />
          ))}
        </>
      )}
    </FileSidebar>
  );
};
