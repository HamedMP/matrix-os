import { createFolderInlineMode, createTerminalInlineMode, openFolderPage, type InlineCreateModes } from "@matrix-os/ui/studio";
import { createStudioFolder } from "@/lib/studio-terminal-host";
import { createWebGitUrlMode } from "@/lib/web-clone-folder";
import { openWebTerminalInFolder } from "./use-web-studio-terminals";

/**
 * Web's modes for the sidebar's inline create row (slice 1d, Figma 99.2), in picker order: Folder (the exclusive mkdir
 * New project uses; home lands in ~/projects, the route's default; the new folder's page opens), Terminal (a terminal
 * tab started in the folder) and fid-team's From a Git URL (clone-folder). Web reaches only its own computer. No Chat
 * or Agent mode: no Web create path takes a folder yet.
 */
export function webInlineCreateModes(thisComputerId: string, thisComputerName: string): InlineCreateModes {
  return [
    createFolderInlineMode({
      homeParent: "projects",
      mkdir: async (input, signal) => (input.computerId === thisComputerId
        ? createStudioFolder({ name: input.name, parent: input.parentFolder, requestId: input.requestId }, signal)
        : { ok: false, code: "other_computer" }),
      onCreated: ({ computerId, folder }) => openFolderPage({ computerId, path: folder }),
    }),
    createTerminalInlineMode({
      open: async (input) => input.computerId === thisComputerId && openWebTerminalInFolder(input.folder, input.name),
    }),
    createWebGitUrlMode({ thisComputerId, thisComputerName }),
  ];
}
