import { lstat, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { BRAIN_NOTE_MAX_BYTES, BRAIN_VAULT_DIR } from "@matrix-os/contracts/brain";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { trashList } from "../trash.js";
import { BrainError } from "./errors.js";
import { createVaultTemp, readVaultFile, type InsideVaultCheck } from "./path-policy.js";

const assertInsideTrash: InsideVaultCheck = async (homePath, absolute, handle) => {
  const parent = dirname(absolute);
  const root = resolve(homePath, ".trash");
  const subdir = relative(root, parent);
  if (subdir.startsWith("..") || await realpath(parent) !== join(await realpath(homePath), ".trash", subdir)) {
    throw new BrainError("invalid");
  }
  if (handle) {
    const [opened, named] = await Promise.all([handle.stat(), lstat(absolute)]);
    if (named.isSymbolicLink() || named.dev !== opened.dev || named.ino !== opened.ino) throw new BrainError("conflict");
  }
};

/** Rewrites copies from Trash, including files in a folder moved there. Restore tokens stay valid. */
export async function rewriteTrashedBrainNote(homePath: string, notePath: string, rewrite: (content: string) => string): Promise<boolean> {
  const original = `${BRAIN_VAULT_DIR}/${notePath}`;
  const root = join(homePath, ".trash");
  return withOwnerFileMutation(root, async () => {
    const { entries } = await trashList(homePath);
    let found = false;
    for (const entry of entries) {
      const from = entry.originalPath.replace(/^\/+/, "");
      const path = from === original && entry.type === "file" ? join(homePath, entry.trashPath)
        : entry.type === "directory" && original.startsWith(`${from}/`)
          ? join(homePath, entry.trashPath, original.slice(from.length + 1)) : null;
      if (!path) continue;
      const stored = await readVaultFile(homePath, path, BRAIN_NOTE_MAX_BYTES, assertInsideTrash);
      if (!stored) continue;
      if (!stored.bytes) throw new BrainError("too_large");
      found = true;
      const before = stored.bytes.toString("utf8");
      const after = rewrite(before);
      if (before === after) continue;
      if (Buffer.byteLength(after) > BRAIN_NOTE_MAX_BYTES) throw new BrainError("too_large");
      // One reserved staging file, serialized with Trash mutations and recovered after a crash.
      const temp = join(root, ".brain-note-rewrite.tmp");
      try {
        const stale = await lstat(temp);
        if (!stale.isFile()) throw new BrainError("invalid");
        await unlink(temp);
      } catch (error: unknown) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
      const handle = await createVaultTemp(homePath, temp, assertInsideTrash);
      let published = false;
      try {
        try {
          await handle.writeFile(after, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        await assertInsideTrash(homePath, path);
        const named = await lstat(path);
        if (named.dev !== stored.info.dev || named.ino !== stored.info.ino || named.size !== stored.info.size || named.mtimeMs !== stored.info.mtimeMs) {
          throw new BrainError("conflict");
        }
        await rename(temp, path);
        published = true;
      } finally {
        if (!published) await unlink(temp);
      }
    }
    return found;
  });
}
