import type { FilesPort } from "@mos/client";
import { filesLimits, type FileEntry, type FileErrorCode } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";

import { opProblem } from "./op-copy";
import { computerOf, plainPath, homePath, parentOf } from "./paths";
import { forgetPaths, invalidate } from "./query-cache";
import { listKey, statKey } from "./use-files";

export const folderOf = (path: string) => parentOf(path) ?? homePath;

export const refreshFolders = (folders: readonly string[]) =>
  invalidate(
    [...new Set(folders)].flatMap((folder) => [listKey(folder, false), listKey(folder, true), statKey(folder)]),
  );

const fail = (title: string, code: FileErrorCode, subject: string) =>
  toast({ title, body: opProblem(code, subject), tone: "failed" });

const untitled = { file: ["Untitled", ".md"], folder: ["untitled folder", ""] } as const;

export const createEntry = async (files: FilesPort, folder: string, kind: "file" | "folder") => {
  const [stem, extension] = untitled[kind];
  for (let index = 1; index <= 50; index++) {
    const name = `${stem}${index === 1 ? "" : ` ${index}`}${extension}`;
    const result = await files.create({ folder, name, kind });
    if (result.ok) {
      refreshFolders([folder]);
      return result.value;
    }
    if (result.error !== "exists") {
      fail(kind === "file" ? "Couldn't create the file" : "Couldn't create the folder", result.error, name);
      return null;
    }
  }
  fail("Couldn't create it", "exists", `${stem}${extension}`);
  return null;
};

export const renameEntry = async (files: FilesPort, entry: FileEntry, name: string, undoable = true) => {
  const result = await files.rename({ path: entry.path, name });
  if (!result.ok) {
    fail(`Couldn't rename “${entry.name}”`, result.error, name);
    return null;
  }
  forgetPaths([entry.path]);
  refreshFolders([folderOf(entry.path)]);
  if (undoable) {
    const renamed = result.value;
    toast({
      title: `Renamed to “${renamed.name}”`,
      tone: "done",
      action: { label: "Undo", onSelect: () => void renameEntry(files, renamed, entry.name, false) },
    });
  }
  return result.value;
};

const plural = (count: number, one: string) => (count === 1 ? one : `${count} items`);

export const trashEntries = async (files: FilesPort, entries: readonly FileEntry[]) => {
  if (entries.length === 0) return false;
  const result = await files.trash({ paths: entries.map((entry) => entry.path) });
  refreshFolders(entries.map((entry) => folderOf(entry.path)));
  if (!result.ok) {
    fail("Couldn't move to Trash", result.error, entries[0]?.name ?? "");
    return false;
  }
  forgetPaths(entries.map((entry) => entry.path));
  toast({ title: `Moved ${plural(entries.length, `“${entries[0]?.name ?? ""}”`)} to Trash`, tone: "done" });
  return true;
};

export const duplicateEntry = async (files: FilesPort, entry: FileEntry) => {
  const result = await files.duplicate({ path: entry.path });
  if (!result.ok) {
    fail(`Couldn't duplicate “${entry.name}”`, result.error, entry.name);
    return null;
  }
  refreshFolders([folderOf(entry.path)]);
  return result.value;
};

export type TransferMode = "copy" | "move";

export const transferEntries = async (
  files: FilesPort,
  paths: readonly string[],
  folder: string,
  mode: TransferMode,
  undoable = true,
): Promise<readonly FileEntry[]> => {
  if (paths.some((path) => computerOf(path) !== computerOf(folder))) {
    fail("Choose a folder on the same computer", "not-allowed", folder);
    return [];
  }
  const moving = paths.filter((path) => mode === "copy" || folderOf(path) !== folder);
  if (moving.length === 0) return [];
  const result = await files.transfer({ paths: moving, folder, mode });
  refreshFolders([folder, ...moving.map(folderOf)]);
  if (!result.ok) {
    fail(mode === "copy" ? "Couldn't copy" : "Couldn't move", result.error, moving[0] ?? "");
    return [];
  }
  if (mode === "move") forgetPaths(moving);
  const moved = result.value.entries;
  const origins = moving.map(folderOf);
  const undo =
    mode === "move" && undoable
      ? {
          label: "Undo",
          onSelect: () => {
            moved.forEach((entry, index) => {
              const origin = origins[index];
              if (origin !== undefined) void transferEntries(files, [entry.path], origin, "move", false);
            });
          },
        }
      : undefined;
  toast({
    title: `${mode === "copy" ? "Copied" : "Moved"} ${plural(moved.length, `“${moved[0]?.name ?? ""}”`)}`,
    tone: "done",
    ...(undo ? { action: undo } : {}),
  });
  return moved;
};

export const uploadFiles = async (files: FilesPort, folder: string, picked: readonly File[]) => {
  const added: FileEntry[] = [];
  for (const file of picked.slice(0, filesLimits.batchPaths)) {
    if (computerOf(folder) && file.size > filesLimits.remoteBytes) {
      toast({
        title: `Couldn’t add “${file.name}”`,
        body: `Remote files can be up to ${filesLimits.remoteBytes / 1024} KiB.`,
        tone: "failed",
      });
      continue;
    }
    if (file.size > filesLimits.uploadBytes) {
      fail(`Couldn't add “${file.name}”`, "too-large", file.name);
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await files.upload({ folder, name: file.name, bytes });
    if (result.ok) added.push(result.value);
    else fail(`Couldn't add “${file.name}”`, result.error, file.name);
  }
  refreshFolders([folder]);
  if (added.length > 0) toast({ title: `Added ${plural(added.length, `“${added[0]?.name ?? ""}”`)}`, tone: "done" });
  return added;
};

export const downloadEntry = async (files: FilesPort, entry: FileEntry) => {
  const result = await files.download({ path: entry.path });
  if (!result.ok) fail(`Couldn't save a copy of “${entry.name}”`, result.error, entry.name);
  else if (result.value.saved) toast({ title: `Saved a copy of “${entry.name}”`, tone: "done" });
};

export const revealEntry = async (files: FilesPort, entry: FileEntry) => {
  const result = await files.reveal({ path: entry.path });
  if (!result.ok) fail("Couldn't show it in the file manager", result.error, entry.name);
};

export const copyPath = async (entry: FileEntry) => {
  try {
    await navigator.clipboard.writeText(plainPath(entry.path));
    toast({ title: "Copied the path", body: plainPath(entry.path), tone: "done", durationMs: 2500 });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    toast({ title: "Couldn't copy the path", body: "The clipboard isn't available.", tone: "failed" });
  }
};
