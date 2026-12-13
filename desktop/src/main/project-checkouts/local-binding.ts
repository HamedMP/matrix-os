import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import { captureLocalFolderRoot, localFolderExcluded, localFolderRelativePath, matchesLocalFolderExclusion } from "../local-folder-authority";
import { readNativeCheckoutGit, readNativeCheckoutProvenance } from "./read-git";

async function directoryIdentity(root: string, directory: string, signal: AbortSignal) {
  const path = localFolderRelativePath(root, directory);
  if (path === null) throw new StudioProjectCheckoutError("forbidden");
  let current = root;
  const lineage: string[] = [];
  for (const component of ["", ...(path ? path.split("/") : [])]) {
    signal.throwIfAborted();
    current = join(current, component);
    const info = await lstat(current, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink()) throw new StudioProjectCheckoutError("invalid_destination");
    lineage.push(`${info.dev}:${info.ino}:${info.birthtimeNs}`);
  }
  if (await realpath(directory) !== directory) throw new StudioProjectCheckoutError("invalid_destination");
  return { physical: lineage.at(-1)!, lineage: lineage.join("/") };
}

async function checkoutIdentity(root: string, path: string, exclusions: readonly string[], signal: AbortSignal) {
  const physical = await directoryIdentity(root, path, signal);
  const key = createHash("sha256").update(path).update("\0").update(physical.physical);
  const git = await readNativeCheckoutProvenance(path, signal);
  if (git.status !== "git") return { value: key.update(git.status).digest("hex"), lineage: physical.lineage, kind: git.status };
  const lineages = [physical.lineage];
  let commonIdentity: string | undefined;
  for (const directory of [git.worktreeRoot, git.gitDirectory, git.commonDirectory]) {
    const relative = localFolderRelativePath(root, directory);
    // The chosen folder may contain .git, but its repo metadata must also stay in the allowed home.
    if (relative === null || matchesLocalFolderExclusion(relative, exclusions)) throw new StudioProjectCheckoutError("forbidden");
    const identity = await directoryIdentity(root, directory, signal);
    key.update("\0").update(directory).update("\0").update(identity.physical);
    lineages.push(identity.lineage);
    if (directory === git.commonDirectory) commonIdentity = identity.physical;
  }
  const worktreeFamily = git.worktreeRoot === path && commonIdentity
    ? createHash("sha256").update(git.commonDirectory).update("\0").update(commonIdentity).digest("hex") : undefined;
  return { value: key.digest("hex"), lineage: lineages.join("|"), kind: git.status, worktreeFamily };
}

function pathFailure(error: unknown): never {
  if (error instanceof StudioProjectCheckoutError) throw error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") throw new StudioProjectCheckoutError("invalid_destination");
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
    const git = await readNativeCheckoutGit(canonical, signal);
    if ((git.status === "clean" || git.status === "dirty") && verified.kind !== "git") {
      throw new StudioProjectCheckoutError("wrong_target");
    }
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
        if (error instanceof StudioProjectCheckoutError || (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
          throw new StudioProjectCheckoutError("wrong_target");
        }
        throw error;
      }
    };
    await assertCurrent();
    signal.throwIfAborted();
    return { path: canonical, name: basename(canonical), git, checkoutIdentity: verified.value, worktreeFamily: verified.worktreeFamily, assertCurrent };
  } catch (error: unknown) {
    signal.throwIfAborted();
    return pathFailure(error);
  }
}
