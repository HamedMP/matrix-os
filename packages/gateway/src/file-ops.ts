import {
  stat as fsStat,
  lstat,
  mkdir,
  rmdir,
  writeFile,
  rename,
  cp,
  access,
  readdir,
  realpath,
} from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { existsSync } from "node:fs";
import {
  isDeniedFileApiPath,
  isDeniedFileApiMutationPath,
  resolveExistingFileApiPath,
  resolveWithinHome,
  resolveWritableFileApiPath,
} from "./path-security.js";
import { getMimeType } from "./file-utils.js";
import { inBrainVault, renameBrainFile, type FileRenameResult, type PrepareBrainFileMoves } from "./files/brain-file-moves.js";

type ErrnoException = NodeJS.ErrnoException;

export interface FileStatResult {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  modified: string;
  created: string;
  mime?: string;
}

export async function fileStat(
  homePath: string,
  requestedPath: string,
): Promise<FileStatResult | null> {
  const resolved = resolveWithinHome(homePath, requestedPath);
  if (!resolved || isDeniedFileApiPath(homePath, requestedPath)) return null;

  try {
    const stats = await fsStat(resolved);
    const name = basename(resolved);
    const type = stats.isDirectory() ? "directory" : "file";

    return {
      name,
      path: requestedPath,
      type,
      size: type === "file" ? stats.size : undefined,
      modified: new Date(stats.mtimeMs).toISOString(),
      created: new Date(stats.birthtimeMs).toISOString(),
      mime: type === "file" ? getMimeType(extname(name)) : undefined,
    };
  } catch (err: unknown) {
    console.warn("[file-ops] Stat failed:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function fileMkdir(
  homePath: string,
  requestedPath: string,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const resolved = resolveWritableFileApiPath(homePath, requestedPath);
  if (!resolved) return { ok: false, error: "Invalid path" };

  try {
    await mkdir(resolved, { recursive: true });
    return { ok: true, path: requestedPath };
  } catch (err: unknown) {
    console.warn("[file-ops] Mkdir failed:", err instanceof Error ? err.message : String(err));
    return { ok: false, error: "Failed to create directory" };
  }
}

/** A folder's identity across renames: device, inode and creation time (an inode number alone is reused). */
async function folderIdentity(path: string): Promise<string | null> {
  try {
    const info = await lstat(path, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null;
  } catch (err: unknown) {
    if ((err as ErrnoException).code === "ENOENT" || (err as ErrnoException).code === "ENOTDIR") return null;
    throw err;
  }
}

/**
 * New folder (D-20): creates exactly this folder and nothing else. A name that
 * already exists answers 409, so the caller picks another instead of adopting a
 * folder someone else made; a missing parent answers 404. Returns the folder's
 * identity, which `fileRemoveNewFolder` needs.
 */
export async function fileMkdirExclusive(
  homePath: string,
  requestedPath: string,
): Promise<{ ok: boolean; path?: string; identity?: string; error?: string; status?: number }> {
  const resolved = resolveWritableFileApiPath(homePath, requestedPath);
  if (!resolved || isDeniedFileApiMutationPath(homePath, requestedPath)) return { ok: false, error: "Invalid path", status: 400 };
  try {
    await mkdir(resolved);
    const identity = await folderIdentity(resolved);
    if (!identity) return { ok: false, error: "Failed to create directory", status: 503 };
    return { ok: true, path: requestedPath, identity };
  } catch (err: unknown) {
    const code = (err as ErrnoException).code;
    if (code === "EEXIST") return { ok: false, error: "Already exists", status: 409 };
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, error: "Not found", status: 404 };
    console.warn("[file-ops] Exclusive mkdir failed:", err instanceof Error ? err.name : "UnknownError");
    return { ok: false, error: "Failed to create directory", status: 503 };
  }
}

/**
 * Cancelling New folder: removes the folder only if it is still the one that
 * was created (same identity) and holds nothing at all. `rmdir` is not
 * recursive and counts hidden files and symlinks, so a folder with any entry
 * stays. Every refusal answers `removed: false`: the folder is kept, and that
 * is not an error for the person who pressed Escape.
 */
export async function fileRemoveNewFolder(
  homePath: string,
  requestedPath: string,
  identity: string,
): Promise<{ ok: boolean; removed?: boolean; error?: string; status?: number }> {
  const resolved = resolveWritableFileApiPath(homePath, requestedPath);
  if (!resolved || isDeniedFileApiMutationPath(homePath, requestedPath)) return { ok: false, error: "Invalid path", status: 400 };
  try {
    if ((await folderIdentity(resolved)) !== identity) return { ok: true, removed: false };
    await rmdir(resolved);
    return { ok: true, removed: true };
  } catch (err: unknown) {
    if (["ENOTEMPTY", "EEXIST", "ENOENT", "ENOTDIR"].includes((err as ErrnoException).code ?? "")) return { ok: true, removed: false };
    console.warn("[file-ops] New folder removal failed:", err instanceof Error ? err.name : "UnknownError");
    return { ok: false, error: "File service unavailable", status: 503 };
  }
}

export async function fileTouch(
  homePath: string,
  requestedPath: string,
  content = "",
): Promise<{ ok: boolean; path?: string; error?: string; status?: number }> {
  const resolved = resolveWritableFileApiPath(homePath, requestedPath);
  if (!resolved || isDeniedFileApiMutationPath(homePath, requestedPath)) return { ok: false, error: "Invalid path" };

  try {
    const dir = dirname(resolved);
    await mkdir(dir, { recursive: true });
    await writeFile(resolved, content, { flag: "wx" });
    return { ok: true, path: requestedPath };
  } catch (err: unknown) {
    if ((err as ErrnoException).code === "EEXIST") {
      return { ok: false, error: "File already exists", status: 409 };
    }
    return { ok: false, error: "Failed to create file" };
  }
}

export async function fileRename(
  homePath: string,
  from: string,
  to: string,
  prepareTrackedMove?: PrepareBrainFileMoves,
): Promise<FileRenameResult> {
  const lexicalFrom = resolveWithinHome(homePath, from);
  const resolvedTo = resolveWritableFileApiPath(homePath, to);
  if (!lexicalFrom || !resolvedTo || isDeniedFileApiMutationPath(homePath, from) || isDeniedFileApiMutationPath(homePath, to)) return { ok: false, error: "Invalid path" };

  if (!existsSync(lexicalFrom)) {
    return { ok: false, error: "Source not found", status: 404 };
  }

  const resolvedFrom = resolveExistingFileApiPath(homePath, from);
  if (!resolvedFrom) return { ok: false, error: "Invalid path" };

  if (existsSync(resolvedTo)) {
    return { ok: false, error: "Destination already exists", status: 409 };
  }

  if (prepareTrackedMove) {
    try {
      // The source can reach Brain through an in-home symlink ancestor. Pass
      // the canonical location to provenance, never the alias from the request.
      const [home, canonicalFrom] = await Promise.all([realpath(homePath), realpath(resolvedFrom)]);
      const move = {
        from: relative(home, canonicalFrom).split(sep).join("/"),
        to: relative(homePath, resolvedTo).split(sep).join("/"),
      };
      if (!move.from || !resolveWithinHome(home, canonicalFrom) || isDeniedFileApiMutationPath(home, move.from)) {
        return { ok: false, error: "Invalid path", status: 400 };
      }
      if (inBrainVault(move.from) || inBrainVault(move.to)) {
        return await renameBrainFile(home, move, prepareTrackedMove);
      }
    } catch (error: unknown) {
      console.warn("[file-ops] Tracked file rename failed:", error instanceof Error ? error.name : "UnknownError");
      return { ok: false, error: "File service unavailable", status: 503 };
    }
  }

  try {
    const dir = dirname(resolvedTo);
    await mkdir(dir, { recursive: true });
    await rename(resolvedFrom, resolvedTo);
    return { ok: true };
  } catch (err: unknown) {
    console.warn("[file-ops] Rename failed:", err instanceof Error ? err.message : String(err));
    return { ok: false, error: "Failed to rename" };
  }
}

export async function fileCopy(
  homePath: string,
  from: string,
  to: string,
): Promise<{ ok: boolean; error?: string; status?: number }> {
  const lexicalFrom = resolveWithinHome(homePath, from);
  const resolvedTo = resolveWritableFileApiPath(homePath, to);
  if (!lexicalFrom || !resolvedTo || isDeniedFileApiMutationPath(homePath, from) || isDeniedFileApiMutationPath(homePath, to)) return { ok: false, error: "Invalid path" };

  if (!existsSync(lexicalFrom)) {
    return { ok: false, error: "Source not found", status: 404 };
  }

  const resolvedFrom = resolveExistingFileApiPath(homePath, from);
  if (!resolvedFrom) return { ok: false, error: "Invalid path" };

  if (existsSync(resolvedTo)) {
    return { ok: false, error: "Destination already exists", status: 409 };
  }

  try {
    const dir = dirname(resolvedTo);
    await mkdir(dir, { recursive: true });
    await cp(resolvedFrom, resolvedTo, { recursive: true });
    return { ok: true };
  } catch (err: unknown) {
    console.warn("[file-ops] Copy failed:", err instanceof Error ? err.message : String(err));
    return { ok: false, error: "Failed to copy" };
  }
}

export async function fileDuplicate(
  homePath: string,
  requestedPath: string,
): Promise<{ ok: boolean; newPath?: string; error?: string; status?: number }> {
  const lexicalSource = resolveWithinHome(homePath, requestedPath);
  if (!lexicalSource || isDeniedFileApiMutationPath(homePath, requestedPath)) return { ok: false, error: "Invalid path" };

  if (!existsSync(lexicalSource)) {
    return { ok: false, error: "Source not found", status: 404 };
  }

  const resolved = resolveExistingFileApiPath(homePath, requestedPath);
  if (!resolved) return { ok: false, error: "Invalid path" };

  const stats = await fsStat(resolved);
  const dir = dirname(requestedPath);
  const name = basename(requestedPath);

  const MAX_COPIES = 100;
  let newName: string;
  if (stats.isDirectory()) {
    newName = `${name} copy`;
    let counter = 2;
    while (counter <= MAX_COPIES && existsSync(join(dirname(resolved), newName))) {
      newName = `${name} copy ${counter}`;
      counter++;
    }
    if (counter > MAX_COPIES) return { ok: false, error: "Too many copies exist" };
  } else {
    const ext = extname(name);
    const base = ext ? name.slice(0, -ext.length) : name;
    newName = ext ? `${base} copy${ext}` : `${base} copy`;
    let counter = 2;
    while (counter <= MAX_COPIES && existsSync(join(dirname(resolved), newName))) {
      newName = ext ? `${base} copy ${counter}${ext}` : `${base} copy ${counter}`;
      counter++;
    }
    if (counter > MAX_COPIES) return { ok: false, error: "Too many copies exist" };
  }

  const resolvedNew = resolveWritableFileApiPath(homePath, join(dir, newName));
  if (!resolvedNew) return { ok: false, error: "Invalid path" };
  const newPath = relative(homePath, resolvedNew);

  try {
    await cp(resolved, resolvedNew, { recursive: true });
    return { ok: true, newPath };
  } catch (err: unknown) {
    console.warn("[file-ops] Duplicate failed:", err instanceof Error ? err.message : String(err));
    return { ok: false, error: "Failed to duplicate" };
  }
}
