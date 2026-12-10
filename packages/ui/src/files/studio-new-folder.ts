import { FolderPlus } from "lucide-react";
import type { StudioComputerId } from "@matrix-os/contracts/studio";
import { createActions, registerCreateAction } from "../studio/registry/registries.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { getActiveContext } from "../studio/registry/top-bar-slots.js";
import { requestFilesNewFolder } from "./new-folder-slot.js";

const NEW_FOLDER_ID = "files.new-folder";

/** Web's Files is the builtin window; Electron passes its native Files tab instead. */
function openFilesBuiltin(computerId: string): void {
  studioHost.host.openTab({ kind: "builtin", computerId: computerId as StudioComputerId, path: "__file-browser__" }, { title: "Files" });
}

/**
 * Figma L7.1 New… › New folder (3184:125248), the menu's last group. It opens Files on the active tab's
 * computer asking for "untitled folder" in that tab's project folder, or the computer's home (t1jb).
 * Idempotent; returns an undo.
 */
export function registerFilesNewFolderAction(options: { openFiles?: (computerId: string) => void } = {}): () => void {
  if (createActions.get(NEW_FOLDER_ID)) return () => undefined;
  const openFiles = options.openFiles ?? openFilesBuiltin;
  return registerCreateAction({
    id: NEW_FOLDER_ID,
    label: "New folder",
    icon: FolderPlus,
    group: "file",
    flag: "studio_v2_ws9",
    run: () => {
      const { computerId, project } = getActiveContext();
      if (!computerId) {
        console.warn("[files] New folder: no active computer");
        return;
      }
      requestFilesNewFolder({ computerId, project: project ?? null });
      openFiles(computerId);
    },
  });
}
