import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { BRAIN_VAULT_DIR, BrainFolderPathSchema, BrainNotePathSchema } from "@matrix-os/contracts/brain";
import { BrainError } from "./errors.js";

/** Names the vault writer creates for atomic saves; the watcher, indexer and tree ignore them. */
export const BRAIN_TEMP_NAME = /^\.(?:[0-9a-f-]{36}\.tmp|.+\.tmp-[0-9a-f-]{36})$/;

export function vaultRoot(homePath: string): string {
  return join(resolve(homePath), BRAIN_VAULT_DIR);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function isMissing(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Resolves a vault-relative path to an absolute one under `~/brain`, refusing traversal, absolute
 * paths, non-`.md` notes, and any existing component that is a symlink (checked with `lstat`, so a
 * link can never point a write outside the vault). Missing trailing components are allowed.
 *
 * This check and the later file operation are separate system calls, so reads and writes also go
 * through `readVaultFile`, `createVaultTemp` and `assertInsideVault`, which check the opened file.
 */
export async function resolveVaultPath(homePath: string, vaultPath: string, kind: "note" | "folder"): Promise<string> {
  const parsed = (kind === "note" ? BrainNotePathSchema : BrainFolderPathSchema).safeParse(vaultPath);
  if (!parsed.success) throw new BrainError("invalid");
  const root = vaultRoot(homePath);
  const target = resolve(root, parsed.data);
  const rel = relative(root, target);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(root, rel) !== target) throw new BrainError("invalid");
  const segments = rel === "" ? [] : rel.split(sep);
  let current = root;
  for (const segment of ["", ...segments]) {
    current = segment === "" ? root : join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new BrainError("invalid");
      const isLast = current === target;
      if (!isLast && !info.isDirectory()) throw new BrainError("invalid");
      if (isLast && kind === "note" && !info.isFile()) throw new BrainError("invalid");
      if (isLast && kind === "folder" && !info.isDirectory()) throw new BrainError("invalid");
    } catch (error: unknown) {
      if (isMissing(error)) return target;
      throw error;
    }
  }
  return target;
}

/** The vault-relative form of an absolute path inside the vault, with `/` separators. */
export function toVaultPath(homePath: string, absolute: string): string {
  return relative(vaultRoot(homePath), absolute).split(sep).join("/");
}

export type InsideVaultCheck = (homePath: string, absolute: string, handle?: FileHandle) => Promise<void>;

/**
 * Confirms that the folder holding `absolute` really is inside the vault: with every link resolved,
 * it must be the folder the vault-relative path names under the real home. A folder that was
 * swapped for a link after `resolveVaultPath` ran fails here. With `handle`, the open file must
 * also be the one now at that name (same device and inode), so a handle that was opened through a
 * swapped folder is refused.
 *
 * Residual risk: Node has no `openat`, so a folder cannot be pinned. A local writer who swaps a
 * folder for a link between this check and the `rename` that follows it can still redirect that
 * one rename. Such a writer already has the owner's file access. The check closes the window for
 * anything slower than a deliberate race, and no read or temp create follows a link at the leaf.
 */
export const assertInsideVault: InsideVaultCheck = async (homePath, absolute, handle) => {
  const root = vaultRoot(homePath);
  const parent = dirname(absolute);
  const rel = relative(root, parent);
  if (rel.startsWith("..") || resolve(root, rel) !== parent) throw new BrainError("invalid");
  let realParent: string;
  let expected: string;
  try {
    realParent = await realpath(parent);
    expected = join(await realpath(resolve(homePath)), BRAIN_VAULT_DIR, rel);
  } catch (error: unknown) {
    if (isMissing(error)) throw new BrainError("invalid");
    throw error;
  }
  if (realParent !== expected) throw new BrainError("invalid");
  if (!handle) return;
  const opened = await handle.stat();
  let named: Stats;
  try {
    named = await lstat(join(realParent, basename(absolute)));
  } catch (error: unknown) {
    if (isMissing(error)) throw new BrainError("invalid");
    throw error;
  }
  if (named.isSymbolicLink() || named.dev !== opened.dev || named.ino !== opened.ino) throw new BrainError("invalid");
};

export interface VaultFileRead {
  info: Stats;
  /** Null when the file is larger than `maxBytes`: nothing was read. */
  bytes: Buffer | null;
}

/**
 * Reads a vault file through one handle opened without following a link at the leaf (`O_NOFOLLOW`).
 * The type check, the size check, the vault check and the read all use that handle, and the read
 * stops at `maxBytes`, so a file that grows or is replaced after the checks is never read past the
 * cap. Returns null when the file is missing; a link or a non-file is `invalid`.
 */
export async function readVaultFile(homePath: string, absolute: string, maxBytes: number, check: InsideVaultCheck = assertInsideVault): Promise<VaultFileRead | null> {
  let handle: FileHandle;
  try {
    // O_NONBLOCK: opening a FIFO placed at the note name must not hang the request.
    handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT") return null;
    // ELOOP: the leaf is a link. ENOTDIR: a parent is no longer a folder. ENXIO: not a regular file.
    if (code === "ELOOP" || code === "ENOTDIR" || code === "ENXIO") throw new BrainError("invalid");
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new BrainError("invalid");
    await check(homePath, absolute, handle);
    if (info.size > maxBytes) return { info, bytes: null };
    let buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.byteLength) {
      const { bytesRead } = await handle.read(buffer, length, buffer.byteLength - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length === buffer.byteLength && length <= maxBytes) {
        // An append overtook fstat. Continue to EOF, keeping one byte to detect overflow.
        const expanded = Buffer.alloc(maxBytes + 1);
        buffer.copy(expanded);
        buffer = expanded;
      }
    }
    // Grew past the cap after the size check: treated like any other oversized file.
    if (length > maxBytes) return { info, bytes: null };
    return { info, bytes: buffer.subarray(0, length) };
  } finally {
    await handle.close();
  }
}

/**
 * Creates a save temp exclusively (`O_EXCL`, which also refuses a link at that name). The folder is
 * checked before the create and the new file after it, before any content is written.
 */
export async function createVaultTemp(homePath: string, absolute: string, check: InsideVaultCheck = assertInsideVault): Promise<FileHandle> {
  await check(homePath, absolute);
  const handle = await open(absolute, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await check(homePath, absolute, handle);
  } catch (error: unknown) {
    await handle.close();
    // The empty file is ours (exclusive create); it must not be left wherever it landed.
    await unlink(absolute).catch((cleanup: unknown) => {
      if (errorCode(cleanup) !== "ENOENT") console.warn("[brain] temp cleanup failed:", errorCode(cleanup) ?? "unknown");
    });
    throw error;
  }
  return handle;
}
