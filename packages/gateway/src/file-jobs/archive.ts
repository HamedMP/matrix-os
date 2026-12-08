import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open as openFile, readFile, readdir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { Unzip, UnzipInflate, zip, type Zippable } from "fflate";
import { FILE_EXTRACT_MAX_RATIO, FILE_JOB_MAX_BYTES, FILE_JOB_MAX_ENTRIES } from "@matrix-os/contracts";
import { isDeniedFileApiMutationPath, isDeniedFileApiPath, resolveWithinHome } from "../path-security.js";
import { renameWithoutReplacing } from "../rename-no-replace.js";

export type FileJobErrorCode = "invalid_path" | "not_found" | "conflict" | "brain_tracked" | "too_large" | "unsafe_archive" | "busy" | "unavailable";

export class FileJobError extends Error {
  constructor(public readonly code: FileJobErrorCode) {
    super(code);
    this.name = "FileJobError";
  }
}

/** A home-relative path the Files API may read (and, when `write`, change). */
export function checkedJobPath(homePath: string, path: string, write: boolean): { full: string; rel: string } {
  const full = resolveWithinHome(homePath, path);
  if (!full || isDeniedFileApiPath(homePath, path) || (write && isDeniedFileApiMutationPath(homePath, path))) throw new FileJobError("invalid_path");
  const rel = relative(homePath, full).split(sep).join("/");
  if (!rel || rel.startsWith("..")) throw new FileJobError("invalid_path");
  return { full, rel };
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** `Archive.zip`, `Archive 2.zip`, … the first name not taken in `folder`. */
export async function freeName(folder: string, stem: string, extension: string): Promise<string> {
  for (let index = 1; index < 10_000; index += 1) {
    const name = index === 1 ? `${stem}${extension}` : `${stem} ${index}${extension}`;
    if (!(await exists(join(folder, name)))) return name;
  }
  throw new FileJobError("conflict");
}

/**
 * Compress (F-11): a zip of the selected items, written next to them. Symlinks
 * and denied paths are left out; the entry count and the bytes read are capped
 * before anything is written, and the archive is created exclusively.
 */
export async function compressFiles(homePath: string, paths: readonly string[]): Promise<string> {
  const items = paths.map((path) => checkedJobPath(homePath, path, false));
  const folder = dirname(items[0]!.full);
  if (items.some((item) => dirname(item.full) !== folder)) throw new FileJobError("invalid_path");
  checkedJobPath(homePath, relative(homePath, join(folder, "x.zip")), true);
  const files: Zippable = {};
  let count = 0;
  let bytes = 0;
  const add = async (full: string, name: string): Promise<void> => {
    const rel = relative(homePath, full).split(sep).join("/");
    if (isDeniedFileApiPath(homePath, rel)) return;
    const info = await lstat(full);
    if (info.isSymbolicLink()) return;
    if (++count > FILE_JOB_MAX_ENTRIES) throw new FileJobError("too_large");
    if (info.isDirectory()) {
      const children = await readdir(full);
      if (children.length === 0) files[`${name}/`] = new Uint8Array(0);
      for (const child of children) await add(join(full, child), `${name}/${child}`);
      return;
    }
    if (!info.isFile()) return;
    bytes += info.size;
    if (bytes > FILE_JOB_MAX_BYTES) throw new FileJobError("too_large");
    files[name] = await readFile(full);
  };
  try {
    for (const item of items) await add(item.full, basename(item.full));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileJobError("not_found");
    throw error;
  }
  const data = await new Promise<Uint8Array>((resolve, reject) => zip(files, { level: 6 }, (error, out) => error ? reject(error) : resolve(out)));
  const stem = items.length === 1 ? basename(items[0]!.full) : "Archive";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const name = await freeName(folder, stem, ".zip");
    try {
      await writeFile(join(folder, name), data, { flag: "wx" });
      return relative(homePath, join(folder, name)).split(sep).join("/");
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new FileJobError("conflict");
}

interface CentralEntry { name: string; compressed: number; size: number; crc: number; symlink: boolean }

/** The zip's central directory: names, sizes and whether an entry is a Unix symlink. */
function readCentralDirectory(data: Uint8Array): CentralEntry[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = -1;
  for (let offset = data.byteLength - 22; offset >= Math.max(0, data.byteLength - 22 - 65_535); offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw new FileJobError("unsafe_archive");
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  if (count > FILE_JOB_MAX_ENTRIES) throw new FileJobError("too_large");
  const entries: CentralEntry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: false });
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > data.byteLength || view.getUint32(offset, true) !== 0x02014b50) throw new FileJobError("unsafe_archive");
    const madeBy = view.getUint16(offset + 4, true) >> 8;
    const compressed = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const mode = view.getUint32(offset + 38, true) >>> 16;
    const name = decoder.decode(data.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, compressed, size, crc: view.getUint32(offset + 16, true), symlink: madeBy === 3 && (mode & 0o170000) === 0o120000 });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** A relative entry name that stays inside the target folder. */
function safeEntryName(name: string): boolean {
  if (!name || name.length > 1024 || name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return name.split("/").every((part, index, parts) => part !== ".." && part !== "." && (part !== "" || index === parts.length - 1));
}

/**
 * Extract (F-11): a zip into a new folder next to it. The whole archive is
 * checked first (no `..`, absolute or symlink entries, entry and byte caps,
 * at most 100:1 expansion), then inflated into a temporary folder a bounded
 * slice of input at a time, with the bytes counted as they arrive and a
 * deadline, and only a complete result is moved into place.
 */
export const EXTRACT_INPUT_CHUNK_BYTES = 16 * 1024;
const EXTRACT_DEADLINE_MS = 60_000;

/**
 * Reads the archive through one descriptor (no link followed), so the size that
 * is checked is the size of the file that is read; never more than the job cap.
 */
async function readArchive(path: string, deadline: number): Promise<Uint8Array> {
  let file: FileHandle;
  try {
    file = await openFile(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new FileJobError("not_found");
    if (code === "ELOOP") throw new FileJobError("invalid_path");
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new FileJobError("invalid_path");
    if (info.size > FILE_JOB_MAX_BYTES) throw new FileJobError("too_large");
    const data = Buffer.allocUnsafe(info.size);
    let total = 0;
    while (total < data.byteLength) {
      if (Date.now() >= deadline) throw new FileJobError("too_large");
      const { bytesRead } = await file.read(data, total, Math.min(4 * 1024 * 1024, data.byteLength - total), total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    return data.subarray(0, total);
  } finally {
    await file.close();
  }
}

export async function extractArchive(homePath: string, path: string, options: { deadlineMs?: number } = {}): Promise<string> {
  // One deadline for the whole job: reading the archive, inflating it and publishing the result.
  const deadline = Date.now() + (options.deadlineMs ?? EXTRACT_DEADLINE_MS);
  const archive = checkedJobPath(homePath, path, false);
  const folder = dirname(archive.full);
  checkedJobPath(homePath, relative(homePath, join(folder, "x")), true);
  const data = await readArchive(archive.full, deadline);
  const entries = readCentralDirectory(data);
  if (entries.some((entry) => entry.symlink || !safeEntryName(entry.name))) throw new FileJobError("unsafe_archive");
  const declared = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (declared > FILE_JOB_MAX_BYTES || declared > Math.max(1, data.byteLength) * FILE_EXTRACT_MAX_RATIO) throw new FileJobError("too_large");
  // The manifest: every entry the archive lists, once. Each must arrive with its declared length and checksum.
  const manifest = new Map(entries.map((entry) => [entry.name, entry]));
  if (manifest.size !== entries.length) throw new FileJobError("unsafe_archive");
  const arrived = new Map<string, { size: number; crc: number }>();
  const limit = Math.min(FILE_JOB_MAX_BYTES, Math.max(1, data.byteLength) * FILE_EXTRACT_MAX_RATIO);

  const tempName = `.extract-${randomBytes(6).toString("hex")}`;
  const temp = join(folder, tempName);
  await mkdir(temp);
  // Every write to the staging folder, in order. Each step waits for the chain, so at most one
  // step's output is in memory, and the chain has settled before the folder is renamed or removed.
  let writes: Promise<void> = Promise.resolve();
  let failure: unknown = null;
  let open: FileHandle | null = null;
  const fail = (error: unknown) => { failure ??= error; };
  const queue = (step: () => Promise<void>) => {
    writes = writes.then(async () => {
      if (failure === null) await step();
    }).catch(fail);
  };
  try {
    let written = 0;
    const unzipper = new Unzip((file) => {
      if (failure !== null) return;
      // Local headers must name the same safe entries the central directory listed, each once.
      if (!manifest.has(file.name) || arrived.has(file.name) || !safeEntryName(file.name)) { fail(new FileJobError("unsafe_archive")); return; }
      const target = join(temp, file.name);
      const seen = { size: 0, crc: 0 };
      if (file.name.endsWith("/")) {
        arrived.set(file.name, seen);
        queue(async () => { await mkdir(target, { recursive: true }); });
        return;
      }
      queue(async () => {
        await mkdir(dirname(target), { recursive: true });
        open = await openFile(target, "wx");
      });
      file.ondata = (error, chunk, final) => {
        if (error) { fail(new FileJobError("unsafe_archive")); return; }
        if (failure !== null) return;
        written += chunk.byteLength;
        // Bytes are counted as they inflate, so a header that lies about sizes still stops here.
        if (written > limit) { fail(new FileJobError("too_large")); file.terminate(); return; }
        seen.size += chunk.byteLength;
        seen.crc = crc32(chunk, seen.crc);
        // Only an entry whose last byte arrived counts as there.
        if (final) arrived.set(file.name, seen);
        queue(async () => {
          if (chunk.byteLength > 0) await open!.writeFile(chunk);
          if (final) {
            await open!.close();
            open = null;
          }
        });
      };
      file.start();
    });
    unzipper.register(UnzipInflate);
    // The inflater turns each call's input into output before it returns. A bounded slice per
    // call bounds that output (deflate expands at most ~1032:1), lets the limit above stop the
    // job between slices, and gives the event loop a turn so other requests are served.
    for (let offset = 0; failure === null; offset += EXTRACT_INPUT_CHUNK_BYTES) {
      if (Date.now() >= deadline) { fail(new FileJobError("too_large")); break; }
      const last = offset + EXTRACT_INPUT_CHUNK_BYTES >= data.byteLength;
      try {
        unzipper.push(data.subarray(offset, offset + EXTRACT_INPUT_CHUNK_BYTES), last);
      } catch (error: unknown) {
        console.warn("[file-jobs] Archive could not be read:", error instanceof Error ? error.name : "UnknownError");
        fail(new FileJobError("unsafe_archive"));
      }
      await writes;
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (last) break;
    }
    await writes;
    if (failure !== null) throw failure;
    if (open !== null) throw new FileJobError("unsafe_archive");
    // Nothing is published unless it is everything the archive lists, byte for byte.
    for (const entry of entries) {
      const got = arrived.get(entry.name);
      if (!got || got.size !== entry.size || (got.crc >>> 0) !== entry.crc) throw new FileJobError("unsafe_archive");
    }
    // Published with a no-replace rename: a name taken since it was chosen is skipped, never replaced.
    const stem = basename(archive.full).replace(/\.zip$/i, "") || "Archive";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (Date.now() >= deadline) throw new FileJobError("too_large");
      const name = await freeName(folder, stem, "");
      const outcome = await renameWithoutReplacing(folder, tempName, name);
      if (outcome === "renamed") return relative(homePath, join(folder, name)).split(sep).join("/");
      if (outcome !== "occupied") throw new FileJobError("unavailable");
    }
    throw new FileJobError("conflict");
  } catch (error: unknown) {
    // Pending writes finish (or fail) first: nothing may still be writing into a folder being removed.
    await writes;
    const unfinished = open as FileHandle | null;
    if (unfinished) {
      await unfinished.close().catch((closeError: unknown) => {
        console.warn("[file-jobs] Staged file close failed:", closeError instanceof Error ? closeError.name : "UnknownError");
      });
    }
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}
