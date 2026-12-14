import type { WorldSnapshot } from "@mos/client";
import { FolderOpen, FolderPlus, Folders, LayoutGrid, Settings, SquarePlus, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

import { fileIcon, fileLabel } from "../files/format";
import type { Place } from "../keyboard/places";
import { computerIcon } from "../labels";
import { libraryIcon } from "./icons";

export type PlaceView = { readonly icon: ReactNode; readonly label: string };

export type TerminalLabel = (computerId: string) => string | undefined;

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
    case "file":
      return { icon: fileIcon(place.path), label: fileLabel(place.path) };
    case "computer": {
      const computer = world.computers.find((candidate) => candidate.id === place.computerId);
      if (!computer) return undefined;
      const terminal = terminalLabel?.(computer.id);
      if (!terminal) return { icon: computerIcon(computer), label: computer.name };
      return {
        icon: <SquareTerminal />,
        label: computer.isThisComputer ? terminal : `${terminal} · ${computer.name}`,
      };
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
