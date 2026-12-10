import { createFolderInlineMode, createTerminalInlineMode, openFolderPage, type InlineCreateModes } from "@matrix-os/ui/studio";
import { createStudioTerminalInFolder, mkdirStudioFolder } from "../../lib/studio-terminal-host";
import { useShellSessions } from "../../stores/shell-sessions";
import { useTabs } from "../../stores/tabs";
import { createDesktopGitUrlMode } from "../board/clone-folder";
import { activateStudioTab } from "./studio-actions";

/** Shows the tab just opened (Studio's surface switch), as the sidebar's own openers do. */
function showActiveTab(): void {
  const active = useTabs.getState().activeTabId;
  if (active) activateStudioTab(active);
}

/** Opens (or focuses) a terminal session's Studio tab, as the folder page's "Open terminal here" does. */
function openTerminalTab(sessionName: string): void {
  const session = useShellSessions.getState().sessions.find((entry) => entry.name === sessionName);
  useTabs.getState().openTab({ kind: "terminal", title: session?.subtitle ?? sessionName, sessionName });
  showActiveTab();
}

/**
 * Electron's modes for the sidebar's inline create row (slice 1d, Figma 99.2), in picker order: Folder (the exclusive
 * mkdir New project uses, on the row's Matrix computer; home lands in ~/projects, the route's default; the new folder's
 * page opens), Terminal (a
 * terminal started in the folder on the window's Matrix computer, named after the folder, then opened; the typed name
 * is not used yet) and fid-team's From a Git URL (clone-folder). No Chat or Agent mode: no create path takes a folder.
 */
export function desktopInlineCreateModes(): InlineCreateModes {
  return [
    createFolderInlineMode({
      homeParent: "projects",
      mkdir: (input, signal) => mkdirStudioFolder({ computerId: input.computerId, name: input.name, parent: input.parentFolder, requestId: input.requestId }, signal),
      onCreated: ({ computerId, folder }) => { openFolderPage({ computerId, path: folder }); showActiveTab(); },
    }),
    createTerminalInlineMode({
      open: async (input) => {
        const sessionName = await createStudioTerminalInFolder(input.computerId, input.folder);
        if (!sessionName) return false;
        openTerminalTab(sessionName);
        return true;
      },
      failure: "Couldn't start a terminal in this folder. Try again.",
    }),
    createDesktopGitUrlMode(),
  ];
}
