import { lstat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { StudioProjectCheckoutError, type StudioCheckoutGit } from "@matrix-os/contracts/studio";
import { localFolderRelativePath, matchesLocalFolderExclusion } from "../local-folder-authority";
import { fileIdentity, observeLocalDirectory, readLocalGitMetadata } from "../local-folder-files";

const controls = /\p{Cc}/u;
const notGit: StudioCheckoutGit = { branch: null, ahead: null, behind: null, status: "not_git" };

async function markerAt(path: string) {
  try { return await lstat(path, { bigint: true }); }
  catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return null;
    throw error;
  }
}

function branchFromHead(head: string | null) {
  const branch = head?.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : null;
  if (!branch || branch.length > 255 || controls.test(branch) || /[ ~^:?*\[\\]|\.\.|@\{/.test(branch)
    || branch.startsWith("-") || branch.endsWith(".")) return null;
  return branch.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")) ? branch : null;
}

/** Git metadata may name a linked worktree. Follow only bounded pointers within the verified installation home. */
export async function readNativeCheckoutMetadata(root: string, directory: string, exclusions: readonly string[], signal: AbortSignal) {
  function allowedPath(path: string) {
    const result = localFolderRelativePath(root, path);
    if (result === null || matchesLocalFolderExclusion(result, exclusions)) throw new StudioProjectCheckoutError("forbidden");
    return result;
  }
  function pointer(from: string, value: string | null) {
    if (!value || controls.test(value)) throw new StudioProjectCheckoutError("invalid_destination");
    const path = resolve(from, value);
    if (value !== path && value !== relative(from, path)) throw new StudioProjectCheckoutError("invalid_destination");
    allowedPath(path);
    return path;
  }
  const observe = (path: string) => observeLocalDirectory(root, allowedPath(path), signal);
  let worktree = directory;
  let marker = await markerAt(join(worktree, ".git"));
  while (!marker && worktree !== root) {
    signal.throwIfAborted();
    worktree = dirname(worktree);
    marker = await markerAt(join(worktree, ".git"));
  }
  if (!marker) return { kind: "not_git" as const, git: notGit };
  if (!marker.isDirectory() && !marker.isFile()) throw new StudioProjectCheckoutError("invalid_destination");

  const tree = await observe(worktree);
  const markerPath = join(worktree, ".git");
  const locator = marker.isFile() ? await readLocalGitMetadata(root, tree, ".git", signal) : null;
  const gitDirPath = marker.isDirectory() ? markerPath
    : pointer(worktree, locator?.startsWith("gitdir: ") ? locator.slice(8) : null);
  const gitDir = await observe(gitDirPath);
  const commonMarker = await markerAt(join(gitDirPath, "commondir"));
  let common = gitDir;
  let commonPointer: string | null = null;
  let backlink: string | null = null;
  if (commonMarker) {
    if (marker.isDirectory() || !commonMarker.isFile()) throw new StudioProjectCheckoutError("invalid_destination");
    commonPointer = await readLocalGitMetadata(root, gitDir, "commondir", signal);
    backlink = await readLocalGitMetadata(root, gitDir, "gitdir", signal);
    const commonPath = pointer(gitDirPath, commonPointer);
    const back = pointer(gitDirPath, backlink);
    if (dirname(gitDirPath) !== join(commonPath, "worktrees") || back !== markerPath) {
      throw new StudioProjectCheckoutError("invalid_destination");
    }
    common = await observe(commonPath);
  }
  await observe(join(common.directory, "objects"));
  const branch = branchFromHead(await readLocalGitMetadata(root, gitDir, "HEAD", signal));
  if (commonMarker && (await readLocalGitMetadata(root, gitDir, "commondir", signal) !== commonPointer
    || await readLocalGitMetadata(root, gitDir, "gitdir", signal) !== backlink)) throw new StudioProjectCheckoutError("wrong_target");
  if (!commonMarker && await markerAt(join(gitDirPath, "commondir"))) throw new StudioProjectCheckoutError("wrong_target");
  const currentMarker = await markerAt(markerPath);
  if (!currentMarker || fileIdentity(currentMarker) !== fileIdentity(marker)
    || (await observe(worktree)).lineage !== tree.lineage
    || (await observe(gitDir.directory)).identity !== gitDir.identity
    || (await observe(common.directory)).lineage !== common.lineage) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  return { kind: "git" as const, proof: [tree, gitDir, common], marker: marker.isFile() ? fileIdentity(marker) : null,
    common, worktree, git: { branch, ahead: null, behind: null, status: "unavailable" } satisfies StudioCheckoutGit };
}
