import type { Stats } from "node:fs";
import { lstat, opendir, stat } from "node:fs/promises";
import path from "node:path";
import { filesLimits, mimeForName, type FileEntry, type FileKind, type ListFilesRequest } from "@mos/contracts";

import { FileError, fileErrorCode, realPathInside, resolveInsideHome, toHomePath, type Home } from "./paths.ts";

const entryOf = (home: Home, lexical: string, stats: Stats, kind: FileKind): FileEntry => {
  const name = path.basename(lexical) || lexical;
  const mime = kind === "file" ? mimeForName(name) : undefined;
  return {
    path: toHomePath(home, lexical),
    name,
    kind,
    size: kind === "file" ? stats.size : 0,
    modifiedAt: new Date(Math.max(0, stats.mtimeMs)).toISOString(),
    ...(mime === undefined ? {} : { mime }),
  };
};

const kindOf = (stats: Stats): FileKind => (stats.isDirectory() ? "folder" : "file");

export const describe = async (home: Home, lexical: string): Promise<FileEntry> => {
  const link = await lstat(lexical);
  if (!link.isSymbolicLink()) return entryOf(home, lexical, link, kindOf(link));
  try {
    const real = await realPathInside(home, lexical);
    const target = await stat(real);
    return entryOf(home, lexical, target, kindOf(target));
  } catch (error) {
    const code = fileErrorCode(error);
    if (code !== "not-found" && code !== "not-allowed") throw error;
    return entryOf(home, lexical, link, "symlink");
  }
};

export const statEntry = async (home: Home, input: string): Promise<FileEntry> => {
  const { lexical } = await resolveInsideHome(home, input);
  return describe(home, lexical);
};

const byFolderThenName = (
  a: { readonly name: string; readonly folder: boolean },
  b: { readonly name: string; readonly folder: boolean },
) => (a.folder === b.folder ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.folder ? -1 : 1);

const describeBatch = async (home: Home, folder: string, names: readonly string[]) => {
  const described = await Promise.all(
    names.map(async (name) => {
      try {
        return await describe(home, path.join(folder, name));
      } catch (error) {
        const code = fileErrorCode(error);
        if (code === "not-found" || code === "not-allowed") return undefined;
        throw error;
      }
    }),
  );
  return described.filter((entry) => entry !== undefined);
};

export const listFolder = async (home: Home, request: ListFilesRequest) => {
  const { lexical, real } = await resolveInsideHome(home, request.path);
  const folder = await describe(home, lexical);
  if (folder.kind !== "folder") throw new FileError("not-a-folder");
  const found: { name: string; folder: boolean }[] = [];
  let truncated = false;
  for await (const dirent of await opendir(real)) {
    if (!request.hidden && dirent.name.startsWith(".")) continue;
    if (dirent.name.length > filesLimits.nameChars) continue;
    found.push({ name: dirent.name, folder: dirent.isDirectory() });
    if (found.length >= filesLimits.scanEntries) {
      truncated = true;
      break;
    }
  }
  found.sort(byFolderThenName);
  const offset = Number(request.cursor ?? "0");
  const limit = request.limit ?? filesLimits.listEntries;
  const page = found.slice(offset, offset + limit).map((item) => item.name);
  const entries: FileEntry[] = [];
  for (let start = 0; start < page.length; start += 64) {
    entries.push(...(await describeBatch(home, lexical, page.slice(start, start + 64))));
  }
  const next = offset + limit;
  return {
    folder,
    entries,
    nextCursor: next < found.length ? String(next) : null,
    total: found.length,
    truncated,
  };
};
