import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { STORE_ARTIFACT_MAX_BYTES, StoreError } from "@matrix-os/contracts/store";

/**
 * `maxTotalBytes`: only the upload has to fit (STORE_ARTIFACT_MAX_BYTES), and files the owner
 * leaves out are copied first, so a clean copy may be twice that and no more. Without it the
 * per-file and file-count limits alone would let one draft stage about 10 GiB.
 */
export const CLEAN_COPY_LIMITS = { maxFiles: 2000, maxFileBytes: 5 * 1024 * 1024, maxDepth: 16, maxTotalBytes: 2 * STORE_ARTIFACT_MAX_BYTES } as const;
const SKIP_DIR = /^(?:node_modules|\.git|\.hg|\.svn|\.matrix|\.cache|\.turbo|\.next)$/;
/** Text is decided from the bytes (no NUL in the first 8 KiB), never from the extension. */
const TEXT_SNIFF_BYTES = 8192;

export interface CleanFile { path: string; sha256: string; bytes: number; text: boolean }

async function writeAll(out: FileHandle, chunk: Buffer): Promise<void> {
  let written = 0;
  while (written < chunk.length) written += (await out.write(chunk, written, chunk.length - written)).bytesWritten;
}

/** The bytes one clean copy has staged so far; every chunk is counted before it is written. */
interface Budget { used: number }

function spend(budget: Budget, bytes: number): void {
  budget.used += bytes;
  if (budget.used > CLEAN_COPY_LIMITS.maxTotalBytes) throw new StoreError("too_large");
}

/**
 * Reads one source file through a single no-follow handle and writes those same bytes to a new
 * file (exclusive create). The hash, the size and the text flag describe exactly what was copied:
 * the source is never read again by path, so a file replaced during the copy changes nothing here.
 */
async function copyChecked(source: string, destination: string, budget: Budget): Promise<Omit<CleanFile, "path">> {
  // O_NONBLOCK: a path swapped for a FIFO after the lstat cannot hang the open.
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new StoreError("invalid_request");
    if (info.size > CLEAN_COPY_LIMITS.maxFileBytes || budget.used + info.size > CLEAN_COPY_LIMITS.maxTotalBytes) throw new StoreError("too_large");
    const out = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      const hash = createHash("sha256");
      let head = Buffer.alloc(0);
      let bytes = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) {
        const part = chunk as Buffer;
        bytes += part.length;
        // A file that grows while it is read is still held to both limits.
        if (bytes > CLEAN_COPY_LIMITS.maxFileBytes) throw new StoreError("too_large");
        spend(budget, part.length);
        hash.update(part);
        if (head.length < TEXT_SNIFF_BYTES) head = Buffer.concat([head, part.subarray(0, TEXT_SNIFF_BYTES - head.length)]);
        await writeAll(out, part);
      }
      return { sha256: hash.digest("hex"), bytes, text: !head.includes(0) };
    } finally { await out.close(); }
  } finally { await handle.close(); }
}

/**
 * A directory opened without following a symlink (O_DIRECTORY | O_NOFOLLOW). `path` reads that
 * opened directory: on Linux it is the handle's own /proc entry, so the directory's entries and
 * its children are resolved inside the folder that was opened, whatever is renamed over its path
 * afterwards. Elsewhere (development only) Node has no way to read a directory from a handle, so
 * `path` is the original path and `verify` re-checks that it still names the opened folder.
 */
interface PinnedDir { path: string; close(): Promise<void>; verify(): Promise<void> }

async function pinDirectory(path: string): Promise<PinnedDir> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const pinned = process.platform === "linux";
  return {
    path: pinned ? `/proc/self/fd/${handle.fd}` : path,
    close: () => handle.close(),
    async verify() {
      if (pinned) return;
      const [opened, named] = await Promise.all([handle.stat(), lstat(path)]);
      if (named.isSymbolicLink() || named.ino !== opened.ino || named.dev !== opened.dev) throw new StoreError("invalid_request");
    },
  };
}

/**
 * R-SC-1: copies the app's source and build (no node_modules, VCS or dotfiles) into the draft's
 * private staging. The owner's app is only read: symlinks are refused, never followed (the app
 * folder and every folder under it included: each is opened no-follow before it is read), and each
 * file is hashed and copied from one O_NOFOLLOW handle. The whole copy stays under
 * `CLEAN_COPY_LIMITS.maxTotalBytes`.
 */
export async function makeCleanCopy(appDir: string, target: string): Promise<CleanFile[]> {
  // The app folder must be a real folder: a symlink would copy whatever it points at.
  const root = await lstat(appDir);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new StoreError("invalid_request");
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true, mode: 0o700 });
  const files: CleanFile[] = [];
  const budget: Budget = { used: 0 };
  async function walk(dir: PinnedDir, rel: string, depth: number): Promise<void> {
    if (depth > CLEAN_COPY_LIMITS.maxDepth) throw new StoreError("too_large");
    for await (const entry of await opendir(dir.path)) {
      if (entry.name.startsWith(".") || SKIP_DIR.test(entry.name)) continue;
      const source = `${dir.path}/${entry.name}`;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const info = await lstat(source);
      if (info.isSymbolicLink()) throw new StoreError("invalid_request");
      if (info.isDirectory()) {
        // Opened no-follow before it is read: a folder swapped for a symlink since the lstat is
        // refused here (ELOOP or ENOTDIR), not followed.
        const child = await pinDirectory(source);
        try {
          await mkdir(join(target, relPath), { recursive: true, mode: 0o700 });
          await walk(child, relPath, depth + 1);
          await child.verify();
        } finally { await child.close(); }
        continue;
      }
      if (!info.isFile()) continue;
      if (files.length >= CLEAN_COPY_LIMITS.maxFiles || info.size > CLEAN_COPY_LIMITS.maxFileBytes) throw new StoreError("too_large");
      files.push({ path: relPath, ...(await copyChecked(source, join(target, relPath), budget)) });
    }
  }
  try {
    const top = await pinDirectory(appDir);
    try { await walk(top, "", 0); await top.verify(); }
    finally { await top.close(); }
  } catch (error) {
    // A path swapped for a symlink (or for something that is not a folder) after the lstat is
    // refused by the no-follow open; say so the same way.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP" || code === "ENOTDIR") throw new StoreError("invalid_request", error);
    throw error;
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
