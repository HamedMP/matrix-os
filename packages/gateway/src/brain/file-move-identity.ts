import { lstat, realpath } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import { BrainFolderPathSchema } from "@matrix-os/contracts/brain";
import { BrainError } from "./errors.js";
import { assertInsideVault, vaultRoot } from "./path-policy.js";

export type BrainMoveIdentity = { dev: string; ino: string; birthtimeNs: string; kind: "file" | "directory" };

export function brainMoveIdentity(stat: BigIntStats): BrainMoveIdentity {
  if ((!stat.isFile() && !stat.isDirectory()) || stat.birthtimeNs <= 0n) throw new BrainError("conflict");
  return { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs), kind: stat.isFile() ? "file" : "directory" };
}

export function identityKey(identity: BrainMoveIdentity): string {
  return [identity.dev, identity.ino, identity.birthtimeNs, identity.kind].join(":");
}

/** Files owns its batch outcome until its journal disappears. Check only for absence
 * beneath the real owner home; a malformed journal or aliased parent still blocks inference. */
export async function filesBatchMayRollBack(home: string): Promise<boolean> {
  try {
    let parent = await realpath(home);
    for (const part of ["system", "file-jobs", "rename-journal.json"]) {
      const path = join(parent, part);
      try {
        const info = await lstat(path);
        if (part === "rename-journal.json" || !info.isDirectory()) return true;
      } catch (error: unknown) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        // A parent replaced with a symlink between the lstat calls cannot attest to absence.
        return await realpath(parent) !== parent;
      }
      parent = path;
    }
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error) return true;
    throw error;
  }
}

/** A missing name is proof only beneath real, unaliased vault directories. */
export async function inspectMovePath(home: string, path: string): Promise<string | null> {
  if (!path || !BrainFolderPathSchema.safeParse(path).success) throw new BrainError("invalid");
  const segments = path.split("/");
  let at = vaultRoot(home);
  const root = await lstat(at);
  if (!root.isDirectory()) throw new BrainError("conflict");
  for (const [index, segment] of segments.entries()) {
    at = join(at, segment);
    await assertInsideVault(home, at);
    let stat: BigIntStats;
    try {
      stat = await lstat(at, { bigint: true });
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
    if (index === segments.length - 1) {
      await assertInsideVault(home, at);
      return identityKey(brainMoveIdentity(stat));
    }
    if (!stat.isDirectory()) throw new BrainError("conflict");
  }
  throw new BrainError("invalid");
}
