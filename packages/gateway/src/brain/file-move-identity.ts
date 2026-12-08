import { lstat } from "node:fs/promises";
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
