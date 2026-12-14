import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { HostError } from "./errors.ts";

export class FolderError extends HostError {
  constructor() {
    super("That folder does not exist on this computer.");
  }
}

export function expandFolder(path: string | null, home = homedir()) {
  if (path === null || path === "~") return home;
  const expanded = path.startsWith("~/") ? join(home, path.slice(2)) : path;
  if (!isAbsolute(expanded) || expanded.includes("\0")) throw new FolderError();
  return normalize(expanded);
}

export async function resolveFolder(path: string | null, home = homedir()) {
  const folder = expandFolder(path, home);
  try {
    if ((await stat(folder)).isDirectory()) return folder;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES"].includes(String(error.code))))
      throw error;
  }
  throw new FolderError();
}
