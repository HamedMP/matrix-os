import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { StoreError } from "@matrix-os/contracts/store";

export const CLEAN_COPY_LIMITS = { maxFiles: 2000, maxFileBytes: 5 * 1024 * 1024, maxDepth: 16 } as const;
const SKIP_DIR = /^(?:node_modules|\.git|\.hg|\.svn|\.matrix|\.cache|\.turbo|\.next)$/;
/** Text is decided from the bytes (no NUL in the first 8 KiB), never from the extension. */
const TEXT_SNIFF_BYTES = 8192;

export interface CleanFile { path: string; sha256: string; bytes: number; text: boolean }

async function writeAll(out: FileHandle, chunk: Buffer): Promise<void> {
  let written = 0;
  while (written < chunk.length) written += (await out.write(chunk, written, chunk.length - written)).bytesWritten;
}

/**
 * Reads one source file through a single no-follow handle and writes those same bytes to a new
 * file (exclusive create). The hash, the size and the text flag describe exactly what was copied:
 * the source is never read again by path, so a file replaced during the copy changes nothing here.
 */
async function copyChecked(source: string, destination: string): Promise<Omit<CleanFile, "path">> {
  // O_NONBLOCK: a path swapped for a FIFO after the lstat cannot hang the open.
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new StoreError("invalid_request");
    if (info.size > CLEAN_COPY_LIMITS.maxFileBytes) throw new StoreError("too_large");
    const out = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      const hash = createHash("sha256");
      let head = Buffer.alloc(0);
      let bytes = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) {
        const part = chunk as Buffer;
        bytes += part.length;
        // A file that grows while it is read is still held to the limit.
        if (bytes > CLEAN_COPY_LIMITS.maxFileBytes) throw new StoreError("too_large");
        hash.update(part);
        if (head.length < TEXT_SNIFF_BYTES) head = Buffer.concat([head, part.subarray(0, TEXT_SNIFF_BYTES - head.length)]);
        await writeAll(out, part);
      }
      return { sha256: hash.digest("hex"), bytes, text: !head.includes(0) };
    } finally { await out.close(); }
  } finally { await handle.close(); }
}

/**
 * R-SC-1: copies the app's source and build (no node_modules, VCS or dotfiles) into the draft's
 * private staging. The owner's app is only read: symlinks are refused, never followed (the app
 * folder itself included), and each file is hashed and copied from one O_NOFOLLOW handle.
 */
export async function makeCleanCopy(appDir: string, target: string): Promise<CleanFile[]> {
  // The app folder must be a real folder: a symlink would copy whatever it points at.
  const root = await lstat(appDir);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new StoreError("invalid_request");
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true, mode: 0o700 });
  const files: CleanFile[] = [];
  async function walk(dir: string, rel: string, depth: number): Promise<void> {
    if (depth > CLEAN_COPY_LIMITS.maxDepth) throw new StoreError("too_large");
    for await (const entry of await opendir(dir)) {
      if (entry.name.startsWith(".") || SKIP_DIR.test(entry.name)) continue;
      const source = join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const info = await lstat(source);
      if (info.isSymbolicLink()) throw new StoreError("invalid_request");
      if (info.isDirectory()) {
        await mkdir(join(target, relPath), { recursive: true, mode: 0o700 });
        await walk(source, relPath, depth + 1);
        continue;
      }
      if (!info.isFile()) continue;
      if (files.length >= CLEAN_COPY_LIMITS.maxFiles || info.size > CLEAN_COPY_LIMITS.maxFileBytes) throw new StoreError("too_large");
      files.push({ path: relPath, ...(await copyChecked(source, join(target, relPath))) });
    }
  }
  try { await walk(appDir, "", 0); }
  catch (error) {
    // A path swapped for a symlink after the lstat is refused by O_NOFOLLOW; say so the same way.
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new StoreError("invalid_request", error);
    throw error;
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
