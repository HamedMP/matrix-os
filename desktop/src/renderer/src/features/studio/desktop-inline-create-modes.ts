import { isHomeRelativeFolderPath, studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { createFolderInlineMode, createTerminalInlineMode, openFolderPage, type InlineCreateModes, type SpacePageCreateAction, type StudioSpaceLinkedFolder } from "@matrix-os/ui/studio";
import { activeStudioTabId, bindStudioFolderWrites, createStudioTerminalInFolder, mkdirStudioFolder, openStudioTerminalTab } from "../../lib/studio-terminal-host";
import { createDesktopGitUrlMode } from "../board/clone-folder";
import { activateStudioTab } from "./studio-actions";

/** Shows the tab just opened (Studio's surface switch), as the sidebar's own openers do. */
function showTab(id: string | null): void {
  if (id) activateStudioTab(id);
}

/** Opens (or focuses) a terminal session's Studio tab, as the folder page's "Open terminal here" does. */
function openTerminalTab(sessionName: string): void {
  showTab(openStudioTerminalTab(sessionName));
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
      onCreated: ({ computerId, folder }) => { openFolderPage({ computerId, path: folder }); showTab(activeStudioTabId()); },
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

/** Create only on the active, authenticated runtime named by the persisted Space link. */
export function createDesktopSpaceFolderAction(folder: StudioSpaceLinkedFolder, computerLabel: string, isScopeCurrent: () => boolean): SpacePageCreateAction | undefined {
  if (folder.computer.kind !== "runtime" || !folder.path || !isHomeRelativeFolderPath(folder.path)) return;
  const computerId = studioComputerIdForSlot(folder.computer.runtimeSlot);
  const binding = bindStudioFolderWrites(computerId);
  if (!binding) return;
  return {
    bindingKey: JSON.stringify([binding.bindingKey, folder.path]),
    place: { computerId, parentFolder: folder.path },
    computerLabel,
    mode: createFolderInlineMode({
      mkdir: async (input, signal) => {
        if (!isScopeCurrent() || input.computerId !== computerId || input.parentFolder !== folder.path) return { ok: false, code: "other_computer" };
        return binding.mkdir({ name: input.name, parent: folder.path, requestId: input.requestId }, signal);
      },
      onCreated: ({ folder: path }) => {
        if (!isScopeCurrent() || !binding.isCurrent()) return;
        openFolderPage({ computerId, path });
        showTab(activeStudioTabId());
      },
    }),
  };
}
