import { createFolderInlineMode, type InlineCreateModes } from "@matrix-os/ui/studio";
import { mkdirStudioFolder } from "../../lib/studio-terminal-host";
import { createDesktopGitUrlMode } from "../board/clone-folder";

/**
 * Electron's modes for the sidebar's inline create row (slice 1d, Figma 99.2), in picker order: Folder (the exclusive
 * mkdir New project uses, on the row's Matrix computer; home lands in ~/projects, the route's default) and fid-team's
 * From a Git URL (clone-folder). No Terminal mode: Electron's new-terminal path takes no folder yet; no Chat or Agent
 * mode: no create path takes a folder.
 */
export function desktopInlineCreateModes(): InlineCreateModes {
  return [
    createFolderInlineMode({
      homeParent: "projects",
      mkdir: (input, signal) => mkdirStudioFolder({ computerId: input.computerId, name: input.name, parent: input.parentFolder, requestId: input.requestId }, signal),
    }),
    createDesktopGitUrlMode(),
  ];
}
