import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, opendir, rm } from "node:fs/promises";
import { join } from "node:path";
import { StoreError } from "@matrix-os/contracts/store";

export const CLEAN_COPY_LIMITS = { maxFiles: 2000, maxFileBytes: 5 * 1024 * 1024, maxDepth: 16 } as const;
const SKIP_DIR = /^(?:node_modules|\.git|\.hg|\.svn|\.matrix|\.cache|\.turbo|\.next)$/;
/** Text is decided from the bytes (no NUL in the first 8 KiB), never from the extension. */
const TEXT_SNIFF_BYTES = 8192;

export interface CleanFile { path: string; sha256: string; bytes: number; text: boolean }

/**
 * R-SC-1: copies the app's source and build (no node_modules, VCS or dotfiles) into the draft's
 * private staging. The owner's app is only read: symlinks are refused, never followed, and files
 * are opened with O_NOFOLLOW.
 */
export async function makeCleanCopy(appDir: string, target: string): Promise<CleanFile[]> {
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
      const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
      let sha256: string;
      let head = Buffer.alloc(0);
      try {
        const hash = createHash("sha256");
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          hash.update(chunk as Buffer);
          if (head.length < TEXT_SNIFF_BYTES) head = Buffer.concat([head, (chunk as Buffer).subarray(0, TEXT_SNIFF_BYTES - head.length)]);
        }
        sha256 = hash.digest("hex");
      } finally { await handle.close(); }
      await copyFile(source, join(target, relPath), constants.COPYFILE_EXCL);
      files.push({ path: relPath, sha256, bytes: info.size, text: !head.includes(0) });
    }
  }
  await walk(appDir, "", 0);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
