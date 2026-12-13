import { createHash } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import { StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import { captureLocalFolderRoot, localFolderExcluded, localFolderRelativePath } from "../local-folder-authority";
import { LocalFolderReadError, observeLocalDirectory } from "../local-folder-files";
import { readNativeCheckoutMetadata } from "./read-git";

async function checkoutIdentity(root: string, path: string, exclusions: readonly string[], signal: AbortSignal) {
  const relative = localFolderRelativePath(root, path);
  if (!relative) throw new StudioProjectCheckoutError("forbidden");
  const physical = await observeLocalDirectory(root, relative, signal);
  const key = createHash("sha256").update(path).update("\0").update(physical.physical);
  const repo = await readNativeCheckoutMetadata(root, path, exclusions, signal);
  if (repo.kind === "not_git") return { value: key.update(repo.kind).digest("hex"), lineage: physical.lineage, git: repo.git };
  for (const part of repo.proof) key.update("\0").update(part.directory).update("\0").update(part.physical);
  const worktreeFamily = repo.worktree === path
    ? createHash("sha256").update(repo.common.directory).update("\0").update(repo.common.physical).digest("hex") : undefined;
  return { value: key.digest("hex"), lineage: [physical.lineage, ...repo.proof.map((part) => part.lineage), repo.marker].join("|"),
    git: repo.git, worktreeFamily };
}

function pathFailure(error: unknown): never {
  if (error instanceof StudioProjectCheckoutError) throw error;
  const code = error instanceof LocalFolderReadError ? error.code : (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" || code === "invalid_path" || code === "not_directory") throw new StudioProjectCheckoutError("invalid_destination");
  if (code === "EACCES" || code === "EPERM") throw new StudioProjectCheckoutError("forbidden");
  console.warn("[studio-projects] Local folder unavailable", error instanceof Error ? error.name : "UnknownError");
  throw new StudioProjectCheckoutError("unavailable");
}

/** Resolve only installation-home folders. The inspected checkout is revalidated at the store write boundary. */
export async function inspectLocalProjectCheckout(home: string, protectedPaths: readonly string[], path: string, signal: AbortSignal) {
  if (process.platform === "win32" || !isAbsolute(home)) throw new StudioProjectCheckoutError("unavailable");
  try {
    const origin = await captureLocalFolderRoot(home, protectedPaths);
    const relative = isAbsolute(path) ? localFolderRelativePath(origin.root, path) ?? localFolderRelativePath(home, path) : path;
    if (!relative) throw new StudioProjectCheckoutError("invalid_destination");
    if (localFolderExcluded(relative, origin.exclusions)) throw new StudioProjectCheckoutError("forbidden");
    const canonical = join(origin.root, relative);
    const verified = await checkoutIdentity(origin.root, canonical, origin.exclusions, signal);
    const assertCurrent = async () => {
      signal.throwIfAborted();
      try {
        const latest = await captureLocalFolderRoot(home, protectedPaths);
        if (latest.root !== origin.root || localFolderExcluded(relative, latest.exclusions)) {
          throw new StudioProjectCheckoutError("wrong_target");
        }
        const current = await checkoutIdentity(latest.root, canonical, latest.exclusions, signal);
        if (current.value !== verified.value || current.lineage !== verified.lineage) {
          throw new StudioProjectCheckoutError("wrong_target");
        }
      } catch (error: unknown) {
        signal.throwIfAborted();
        if (error instanceof StudioProjectCheckoutError || error instanceof LocalFolderReadError
          || (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
          throw new StudioProjectCheckoutError("wrong_target");
        }
        throw error;
      }
    };
    await assertCurrent();
    signal.throwIfAborted();
    return { path: canonical, name: basename(canonical), git: verified.git, checkoutIdentity: verified.value, worktreeFamily: verified.worktreeFamily, assertCurrent };
  } catch (error: unknown) {
    signal.throwIfAborted();
    return pathFailure(error);
  }
}
