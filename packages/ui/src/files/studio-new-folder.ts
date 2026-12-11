import { FolderPlus } from "lucide-react";
import type { StudioComputerId } from "@matrix-os/contracts/studio";
import { NEW_FOLDER_SHORTCUT } from "../studio/model/shortcuts.js";
import { createActions, registerCreateAction, registerStudioCommand, studioCommands } from "../studio/registry/registries.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { getActiveContext } from "../studio/registry/top-bar-slots.js";
import { requestFilesNewFolder } from "./files-request-slot.js";

const NEW_FOLDER_ID = "files.new-folder";
const FLAG = "studio_v2_ws9";

/** Web's Files is the builtin window; Electron passes its native Files tab instead. */
function openFilesBuiltin(computerId: string): void {
  studioHost.host.openTab({ kind: "builtin", computerId: computerId as StudioComputerId, path: "__file-browser__" }, { title: "Files" });
}

/**
 * Figma L7.1 New… › New folder (3184:125248), the menu's last group, with ⌘⌥N / Ctrl+Alt+N (WS-3
 * NEW_FOLDER_SHORTCUT; the Studio command binds the key, the menu shows it). It opens Files on the active
 * tab's computer asking for "untitled folder" in that tab's project folder, or the computer's home (t1jb).
 * Idempotent; returns an undo.
 */
export function registerFilesNewFolderAction(options: {
  openFiles?: (computerId: string) => void;
  /** The host's toast, for a New folder that can't start (no Files is open yet to say it). */
  notify?: (message: string) => void;
} = {}): () => void {
  const openFiles = options.openFiles ?? openFilesBuiltin;
  const run = () => {
    if (studioHost.host.openInlineFolder?.()) return;
    const { computerId, project } = getActiveContext();
    if (!computerId) {
      console.warn("[files] New folder: no active computer");
      options.notify?.("Open a computer to add a folder.");
      return;
    }
    requestFilesNewFolder({ computerId, project: project ?? null });
    openFiles(computerId);
  };
  const undo: Array<() => void> = [];
  if (!createActions.get(NEW_FOLDER_ID)) {
    undo.push(registerCreateAction({ id: NEW_FOLDER_ID, label: "New folder", icon: FolderPlus, group: "file", flag: FLAG, shortcut: NEW_FOLDER_SHORTCUT, run }));
  }
  if (!studioCommands.get(NEW_FOLDER_ID)) {
    undo.push(registerStudioCommand({ id: NEW_FOLDER_ID, title: "New folder", group: "Files", icon: FolderPlus, flag: FLAG, shortcut: NEW_FOLDER_SHORTCUT, run }));
  }
  return () => { for (const release of undo.splice(0)) release(); };
}
