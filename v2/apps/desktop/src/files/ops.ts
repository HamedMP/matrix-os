import { constants } from "node:fs";
import {
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import {
  filesLimits,
  type CreateEntryRequest,
  type FileEntry,
  type RenameRequest,
  type TransferRequest,
  type UploadRequest,
} from "@mos/contracts";

import { describe } from "./entries.ts";
import { asFileError, FileError, isInside, type Home } from "./paths.ts";
import { candidateNames, checkName, childPlace, entryInside, folderInside, isExists, type Place } from "./places.ts";

const errno = (error: unknown) => (error instanceof Error && "code" in error ? error.code : undefined);

const missing = async (target: string) => {
  try {
    await lstat(target);
    return false;
  } catch (error) {
    if (errno(error) === "ENOENT") return true;
    throw asFileError(error);
  }
};

const sameInode = async (a: string, b: string) => {
  const [left, right] = await Promise.all([lstat(a), lstat(b)]);
  return left.ino === right.ino && left.dev === right.dev;
};

const copyAcross = async (source: string, target: string) => {
  await copyExclusive(source, target);
  await rm(source, { recursive: true, force: true });
};

export const moveExclusive = async (source: string, target: string) => {
  const stats = await lstat(source);
  if (stats.isFile()) {
    try {
      await link(source, target);
      await unlink(source);
      return;
    } catch (error) {
      if (errno(error) === "EXDEV") return copyAcross(source, target);
      if (errno(error) === "EEXIST" && !(await sameInode(source, target))) throw new FileError("exists");
      if (errno(error) !== "EPERM" && errno(error) !== "ENOTSUP" && errno(error) !== "EEXIST") throw error;
    }
  }
  if (!(await missing(target)) && !(await sameInode(source, target))) throw new FileError("exists");
  try {
    await rename(source, target);
  } catch (error) {
    if (errno(error) !== "EXDEV") throw error;
    await copyAcross(source, target);
  }
};

export const copyExclusive = async (source: string, target: string) => {
  const stats = await lstat(source);
  if (stats.isSymbolicLink()) return symlink(await readlink(source), target);
  if (stats.isFile()) return copyFile(source, target, constants.COPYFILE_EXCL);
  if (!stats.isDirectory()) throw new FileError("not-allowed");
  await mkdir(target);
  try {
    for (const name of await readdir(source)) {
      const options = { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true };
      await cp(path.join(source, name), path.join(target, name), options);
    }
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
};

const claim = async (
  folder: Place,
  name: string,
  suffix: "" | " copy",
  write: (target: string) => Promise<void>,
): Promise<Place> => {
  for (const candidate of candidateNames(name, suffix)) {
    if (candidate.length > filesLimits.nameChars) break;
    const place = childPlace(folder, candidate);
    try {
      await write(place.real);
      return place;
    } catch (error) {
      if (!isExists(error) && !(error instanceof FileError && error.code === "exists")) throw asFileError(error);
    }
  }
  throw new FileError("exists");
};

export const createEntry = async (home: Home, request: CreateEntryRequest, platform: NodeJS.Platform) => {
  checkName(request.name, platform);
  const folder = await folderInside(home, request.folder);
  const place = childPlace(folder, request.name);
  try {
    if (request.kind === "folder") await mkdir(place.real);
    else await (await open(place.real, "wx", 0o644)).close();
  } catch (error) {
    if (isExists(error)) throw new FileError("exists");
    throw asFileError(error);
  }
  return describe(home, place.lexical);
};

export const renameEntry = async (home: Home, request: RenameRequest, platform: NodeJS.Platform) => {
  checkName(request.name, platform);
  const source = await entryInside(home, request.path);
  const target = path.join(path.dirname(source.real), request.name);
  const lexical = path.join(path.dirname(source.lexical), request.name);
  if (target !== source.real) {
    try {
      await moveExclusive(source.real, target);
    } catch (error) {
      throw asFileError(error);
    }
  }
  return describe(home, lexical);
};

export const transferEntries = async (home: Home, request: TransferRequest): Promise<{ entries: FileEntry[] }> => {
  const folder = await folderInside(home, request.folder);
  const sources = await Promise.all(request.paths.map((input) => entryInside(home, input)));
  const entries: FileEntry[] = [];
  for (const source of sources) {
    const stats = await lstat(source.real);
    if (stats.isDirectory() && isInside(source.real, folder.real)) throw new FileError("invalid");
    const name = path.basename(source.real);
    const sameFolder = path.dirname(source.real) === folder.real;
    if (request.mode === "move" && sameFolder) {
      entries.push(await describe(home, source.lexical));
      continue;
    }
    const write = (target: string) =>
      request.mode === "copy" ? copyExclusive(source.real, target) : moveExclusive(source.real, target);
    const place = await claim(folder, name, sameFolder ? " copy" : "", write);
    entries.push(await describe(home, place.lexical));
  }
  return { entries };
};

export const duplicateEntry = async (home: Home, input: string) => {
  const source = await entryInside(home, input);
  const folder = { lexical: path.dirname(source.lexical), real: path.dirname(source.real) };
  const place = await claim(folder, path.basename(source.real), " copy", (target) =>
    copyExclusive(source.real, target),
  );
  return describe(home, place.lexical);
};

export const uploadFile = async (home: Home, request: UploadRequest, platform: NodeJS.Platform) => {
  checkName(request.name, platform);
  if (request.bytes.byteLength > filesLimits.uploadBytes) throw new FileError("too-large");
  const folder = await folderInside(home, request.folder);
  const place = await claim(folder, request.name, "", async (target) => {
    const handle = await open(target, "wx", 0o644);
    try {
      await handle.writeFile(request.bytes);
    } catch (error) {
      await handle.close();
      await rm(target, { force: true });
      throw error;
    }
    await handle.close();
  });
  return describe(home, place.lexical);
};
