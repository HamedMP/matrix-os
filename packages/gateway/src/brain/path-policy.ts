import { lstat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { BRAIN_VAULT_DIR, BrainFolderPathSchema, BrainNotePathSchema } from "@matrix-os/contracts/brain";
import { BrainError } from "./errors.js";

/** Names the vault writer creates for atomic saves; the watcher, indexer and tree ignore them. */
export const BRAIN_TEMP_NAME = /^\.(?:[0-9a-f-]{36}\.tmp|.+\.tmp-[0-9a-f-]{36})$/;

export function vaultRoot(homePath: string): string {
  return join(resolve(homePath), BRAIN_VAULT_DIR);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/**
 * Resolves a vault-relative path to an absolute one under `~/brain`, refusing traversal, absolute
 * paths, non-`.md` notes, and any existing component that is a symlink (checked with `lstat`, so a
 * link can never point a write outside the vault). Missing trailing components are allowed.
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
