import { appsOn, type WorldSnapshot } from "@mos/client";
import { AppWindow, FolderOpen, FolderPlus, Folders, Layers, LayoutGrid, Settings, SquarePlus } from "lucide-react";
import type { ReactNode } from "react";

import { AppArtwork } from "../apps/app-presentation";
import { fileIcon, fileLabel } from "../files/format";
import type { Place } from "../keyboard/places";
import { computerIcon } from "../labels";
import { libraryIcon } from "./icons";

export type PlaceView = { readonly icon: ReactNode; readonly label: string; readonly status?: ReactNode };

export type TerminalLabel = (computerId: string) => PlaceView | undefined;

export const placeView = (place: Place, world: WorldSnapshot, terminalLabel?: TerminalLabel): PlaceView | undefined => {
  switch (place.kind) {
    case "settings":
      return { icon: <Settings />, label: "Settings" };
    case "projects":
      return { icon: <Folders />, label: "Projects" };
    case "spaces":
      return { icon: <LayoutGrid />, label: "Spaces" };
    case "new-project":
      return { icon: <FolderPlus />, label: "New project" };
    case "new-space":
      return { icon: <SquarePlus />, label: "New Space" };
    case "files":
      return { icon: <FolderOpen />, label: "Files" };
    case "apps":
      return { icon: <LayoutGrid />, label: "Apps" };
    case "installed-app": {
      const app = appsOn(world.appInstallations, place.computerId).find((entry) => entry.id === place.appId);
      if (!app) return { icon: <AppWindow />, label: "App unavailable" };
      const computer = world.computers.find((entry) => entry.id === place.computerId);
      const label = computer && !computer.isThisComputer ? `${app.name} · ${computer.name}` : app.name;
      return { icon: <AppArtwork app={app} small />, label };
    }
    case "file":
      return { icon: fileIcon(place.path), label: fileLabel(place.path) };
    case "all-computers":
      return { icon: <Layers />, label: "All computers" };
    case "computer": {
      const computer = world.computers.find((candidate) => candidate.id === place.computerId);
      if (!computer) return undefined;
      const terminal = terminalLabel?.(computer.id);
      if (!terminal) return { icon: computerIcon(computer), label: computer.name };
      return computer.isThisComputer ? terminal : { ...terminal, label: `${terminal.label} · ${computer.name}` };
    }
    case "project": {
      const project = world.projects.find((candidate) => candidate.id === place.projectId);
      return project ? { icon: libraryIcon(project), label: project.name } : undefined;
    }
    case "space": {
      const space = world.spaces.find((candidate) => candidate.id === place.spaceId);
      return space ? { icon: libraryIcon(space), label: space.name } : undefined;
    }
  }
};
