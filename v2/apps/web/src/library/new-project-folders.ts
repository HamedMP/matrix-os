import type { FilesPort } from "@mos/client";
import { FileName, FilePath, type Computer, type ComputerId, type FileErrorCode } from "@mos/contracts";
import { cleanFolderPath, joinFolderPath, type FolderSource } from "@mos/ui/components/column-browser";

import { locatedPath } from "../files/paths";
import { refreshFolders } from "../files/file-ops";

export type Mode = "new" | "existing";
export type Row = { readonly computerId: ComputerId; readonly location: string };

export const folderPath = (mode: Mode, location: string, name: string) => {
  const base = cleanFolderPath(location);
  return mode === "new" ? joinFolderPath(base || "~", name.trim() || "project-name") : base;
};

const messages: Partial<Record<FileErrorCode, string>> = {
  exists: "A folder with that name already exists.",
  "not-found": "This folder could not be found.",
  "not-allowed": "Matrix can only access folders inside your home folder.",
  "not-a-folder": "This path points to a file.",
  unavailable: "Folders on this computer are unavailable.",
};

const failed = (error: FileErrorCode) =>
  ({
    ok: false,
    error: messages[error] ?? "Matrix could not access this folder. Try again.",
  }) as const;

export const foldersOn = (files: FilesPort, computerId: ComputerId | undefined, online: boolean): FolderSource => {
  const target = computerId === undefined ? {} : { computerId };
  return {
    list: async (path, hidden, cursor) => {
      if (!online) return failed("unavailable");
      const result = await files.list({
        ...target,
        path,
        hidden,
        limit: 500,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!result.ok) return failed(result.error);
      return {
        ok: true,
        value: {
          folder: result.value.folder.path,
          entries: result.value.entries.filter((entry) => entry.kind === "folder"),
          nextCursor: result.value.nextCursor,
          truncated: result.value.truncated,
        },
      };
    },
    create: async (folder, name) => {
      if (!online) return failed("unavailable");
      if (!FileName.safeParse(name).success) return { ok: false, error: "Use a folder name without slashes." };
      const result = await files.create({ ...target, folder, name, kind: "folder" });
      if (!result.ok) return failed(result.error);
      refreshFolders([locatedPath(computerId, folder)]);
      return result;
    },
  };
};

export const validLocation = (path: string) => FilePath.safeParse(cleanFolderPath(path)).success;

type LocationResult =
  | { readonly ok: true; readonly locations: readonly { readonly computerId: ComputerId; readonly path: string }[] }
  | { readonly ok: false; readonly error: string };

export const prepareLocations = async (
  files: FilesPort,
  computers: readonly Computer[],
  rows: readonly Row[],
  mode: Mode,
  name: string,
  made: Map<string, string>,
): Promise<LocationResult> => {
  const ready = [];
  for (const row of rows) {
    const computer = computers.find((candidate) => candidate.id === row.computerId);
    if (!computer) return { ok: false, error: "Choose an available computer." };
    const source = foldersOn(
      files,
      computer.isThisComputer ? undefined : computer.id,
      computer.reachability === "online",
    );
    const path = folderPath("existing", row.location, name);
    const parent = await source.list(path, true);
    if (!parent.ok) return { ok: false, error: `${computer.name} · ${parent.error}` };
    ready.push({ computer, source, path: parent.value.folder });
  }

  const locations = [];
  for (const { computer, source, path } of ready) {
    if (mode === "existing") {
      locations.push({ computerId: computer.id, path });
      continue;
    }
    const key = JSON.stringify([computer.id, path, name]);
    let createdPath = made.get(key);
    if (createdPath) {
      const confirmed = await source.list(createdPath, true);
      if (!confirmed.ok) {
        made.delete(key);
        return { ok: false, error: `${computer.name} · ${confirmed.error}` };
      }
    } else {
      const result = await source.create(path, name);
      if (!result.ok) return { ok: false, error: `${computer.name} · ${result.error}` };
      createdPath = result.value.path;
      made.set(key, createdPath);
    }
    locations.push({ computerId: computer.id, path: createdPath });
  }

  return { ok: true, locations };
};
