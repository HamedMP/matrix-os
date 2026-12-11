import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import { isHomeRelativeFolderPath, StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import type { NativeCheckoutBinding } from "./port";
import { readNativeCheckoutGit, readNativeCheckoutProvenance } from "./read-git";
import { createLocalClonePort, readLocalCloneRecipe, type LocalCloneTransfer } from "./local-clone";

async function physicalDirectory(path: string) {
  const canonical = await realpath(path);
  const info = await stat(canonical, { bigint: true });
  if (!info.isDirectory()) throw new StudioProjectCheckoutError("invalid_destination");
  return { path: canonical, identity: `${info.dev}:${info.ino}:${info.birthtimeNs}` };
}

async function checkoutIdentity(directory: Awaited<ReturnType<typeof physicalDirectory>>, signal?: AbortSignal) {
  const git = await readNativeCheckoutProvenance(directory.path, signal);
  const key = createHash("sha256").update(directory.path).update("\0").update(directory.identity);
  if (git.status !== "git") return { identity: key.update(git.status).digest("hex"), kind: git.status };
  const [worktree, metadata, common] = await Promise.all([
    physicalDirectory(git.worktreeRoot), physicalDirectory(git.gitDirectory), physicalDirectory(git.commonDirectory),
  ]);
  for (const part of [worktree, metadata, common]) key.update("\0").update(part.path).update("\0").update(part.identity);
  const worktreeFamily = worktree.path === directory.path
    ? createHash("sha256").update(common.path).update("\0").update(common.identity).digest("hex")
    : undefined;
  return { identity: key.digest("hex"), kind: git.status, worktreeFamily, gitDirectoryIdentity: metadata.identity };
}

export function createLocalCheckoutBinding({ home, profileId, transfer }: {
  home: string; profileId: string; transfer?: LocalCloneTransfer;
}): NativeCheckoutBinding {
  return {
    computerId: "local",
    authorityId: profileId,
    bindingId: profileId,
    clone: createLocalClonePort(home, profileId, transfer),
    async inspect(path, signal) {
      signal?.throwIfAborted();
      const request = resolve(home, path);
      let directory: Awaited<ReturnType<typeof physicalDirectory>>;
      try {
        const root = await realpath(home);
        directory = await physicalDirectory(request);
        const inside = relative(root, directory.path).split(sep).join("/");
        if (!inside || !isHomeRelativeFolderPath(inside)) {
          throw new StudioProjectCheckoutError("invalid_destination");
        }
      } catch (error: unknown) {
        if (error instanceof StudioProjectCheckoutError) throw error;
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) {
          throw new StudioProjectCheckoutError("invalid_destination");
        }
        console.warn("[studio-projects] Local folder unavailable", error instanceof Error ? error.name : "UnknownError");
        throw new StudioProjectCheckoutError("unavailable");
      }
      const verified = await checkoutIdentity(directory, signal);
      async function assertCurrent() {
        signal?.throwIfAborted();
        try {
          const current = await physicalDirectory(request);
          if (current.path !== directory.path || current.identity !== directory.identity
            || (await checkoutIdentity(current, signal)).identity !== verified.identity) {
            throw new StudioProjectCheckoutError("wrong_target");
          }
        } catch (error: unknown) {
          signal?.throwIfAborted();
          if ((error as NodeJS.ErrnoException).code === "ENOENT"
            || (error instanceof StudioProjectCheckoutError && error.code === "invalid_destination")) {
            throw new StudioProjectCheckoutError("wrong_target");
          }
          throw error;
        }
      }
      const git = await readNativeCheckoutGit(directory.path, signal);
      if ((git.status === "clean" || git.status === "dirty") && verified.kind !== "git") {
        throw new StudioProjectCheckoutError("wrong_target");
      }
      const recipeKey = verified.kind === "git" ? await readLocalCloneRecipe(directory.path, signal) : undefined;
      await assertCurrent();
      signal?.throwIfAborted();
      return {
        path: directory.path, name: basename(directory.path), git, recipeKey,
        directoryIdentity: directory.identity, gitDirectoryIdentity: verified.gitDirectoryIdentity,
        checkoutIdentity: verified.identity, assertCurrent,
        ...(verified.worktreeFamily ? { worktreeFamily: verified.worktreeFamily } : {}),
      };
    },
  };
}
