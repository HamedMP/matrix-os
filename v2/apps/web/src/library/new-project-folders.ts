import type { FilesPort } from "@mos/client";
import { FilePath, FileName, type ComputerId, type FileErrorCode } from "@mos/contracts";

export type Mode = "new" | "existing";
export type Row = { readonly computerId: ComputerId; readonly location: string };

export const folderPath = (mode: Mode, location: string, name: string) => {
  const base = location.trim().replace(/\/+$/, "") || "~";
  return mode === "new" ? `${base}/${name.trim() || "project-name"}` : location.trim();
};

const problems: Partial<Record<FileErrorCode, string>> = {
  exists: "A folder with that name is already there. Choose another name, or pick Existing folder.",
  "not-found": "The location folder does not exist. Pick it in the folder list.",
  "not-allowed": "Matrix only creates folders inside your home folder.",
  "not-a-folder": "The location is a file, not a folder.",
  invalid: "Use a folder name without slashes.",
};

export const createFolders = async (files: FilesPort, rows: readonly Row[], name: string): Promise<string | null> => {
  const folderName = FileName.safeParse(name.trim());
  if (!folderName.success) return problems.invalid ?? null;
  for (const row of rows) {
    const folder = FilePath.safeParse(row.location.trim().replace(/\/+$/, "") || "~");
    if (!folder.success) return "Use a location that starts with ~ or /.";
    const made = await files.create({
      computerId: row.computerId,
      folder: folder.data,
      name: folderName.data,
      kind: "folder",
    });
    if (!made.ok) return problems[made.error] ?? "Matrix could not create the folder. Try again.";
  }
  return null;
};

export const saveNote = (filesAvailable: boolean) =>
  filesAvailable
    ? "Folders on other computers are saved as locations; Matrix does not create them there yet."
    : "In the browser Matrix saves these locations only. Open the desktop app to create and browse folders.";
