import { lstat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { defaultFilesExclusions } from "@matrix-os/contracts";
import type { StudioCheckoutGit } from "@matrix-os/contracts/studio";
import {
  GalleryFileError, isFsError, isSupportedGalleryComponent, pinDirectory, type PinnedDirectory,
} from "./app-gallery/pinned-directory.js";
import { isLexicallyDeniedFileApiPath, PROTECTED_HOME_PREFIXES } from "./path-security.js";
import { eligibleFolderPath, folderRelative } from "./project-folder-path.js";

const POINTER_BYTES = 4_096;
const RESTRICTED = [...PROTECTED_HOME_PREFIXES, ...defaultFilesExclusions(process.platform)].map(path => path.toLowerCase());
const CONTROL = /[\u0000-\u001f\u007f]/;

function mayInspect(home: string, path: string): boolean {
  const lower = folderRelative(home, path).toLowerCase();
  return eligibleFolderPath(home, path) && !isLexicallyDeniedFileApiPath(home, path)
    && !RESTRICTED.some(root => lower === root || lower.startsWith(`${root}/`));
}

function metadataPath(home: string, from: string, pointer: string): string | null {
  const path = resolve(from, pointer);
  if (pointer !== path && pointer !== relative(from, path)) return null;
  return mayInspect(home, path) ? path : null;
}

async function entry(directory: PinnedDirectory, name: string) {
  try { return await lstat(join(directory.path, name), { bigint: true }); }
  catch (error) {
    if (isFsError(error, "ENOENT")) return null;
    throw error;
  }
}

async function readPointer(directory: PinnedDirectory, name: string): Promise<string | null> {
  let bytes: Buffer;
  try { bytes = await directory.readFile(name, POINTER_BYTES, { singleLink: true }); }
  catch (error) {
    if (error instanceof GalleryFileError || ["ENOENT", "ELOOP", "ENOTDIR", "EACCES"].some(code => isFsError(error, code))) return null;
    throw error;
  }
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r?\n$/, "");
    return value && !CONTROL.test(value) ? value : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function readBranch(head: string | null): string | null {
  if (!head?.startsWith("ref: refs/heads/")) return null;
  const branch = head.slice("ref: refs/heads/".length);
  if (branch.length > 255 || /[ ~^:?*\[\\]|\.\.|@\{/.test(branch) || branch.startsWith("-") || branch.endsWith(".")) return null;
  return branch.split("/").every(part => isSupportedGalleryComponent(part) && !part.startsWith(".") && !part.endsWith(".lock"))
    ? branch : null;
}

function gitFacts(branch: string | null, status: "unavailable" | "not_git"): StudioCheckoutGit {
  return { branch, status, ahead: null, behind: null };
}

/** Read the checkout and metadata using no-follow directory handles and no Git process. */
export async function observeHostedCheckoutMetadata(home: string, path: string, signal: AbortSignal) {
  if (!mayInspect(home, path)) return null;
  signal.throwIfAborted();

  const checkout = await pinDirectory(path);
  const directories = [checkout];
  try {
    const checkoutId = await checkout.physicalIdentity();
    const marker = await entry(checkout, ".git");
    if (!marker) return { identity: checkoutId, markerIdentity: null, git: gitFacts(null, "not_git") };
    const markerPath = join(path, ".git");
    const locator = marker.isFile() ? await readPointer(checkout, ".git") : null;
    const prefix = "gitdir: ";
    const gitPath = marker.isDirectory() ? markerPath
      : locator?.startsWith(prefix) ? metadataPath(home, path, locator.slice(prefix.length)) : null;
    if (!gitPath || !mayInspect(home, gitPath)) return null;

    signal.throwIfAborted();
    const gitDir = marker.isDirectory() ? await checkout.child(".git") : await pinDirectory(gitPath);
    directories.push(gitDir);
    let commonPath = gitPath;
    let common = gitDir;
    const commonMarker = await entry(gitDir, "commondir");
    if (marker.isFile()) {
      if (!commonMarker) return null;
      const pointer = await readPointer(gitDir, "commondir");
      const target = pointer && metadataPath(home, gitPath, pointer);
      if (!target || dirname(gitPath) !== join(target, "worktrees")) return null;
      commonPath = target;
      common = await pinDirectory(commonPath);
      directories.push(common);
    } else if (commonMarker) {
      return null;
    }
    directories.push(await common.child("objects"));

    if (marker.isFile()) {
      const backlink = await readPointer(gitDir, "gitdir");
      if (!backlink || metadataPath(home, gitPath, backlink) !== markerPath) return null;
      const current = await entry(checkout, ".git");
      if (!current?.isFile() || current.dev !== marker.dev || current.ino !== marker.ino
        || current.birthtimeNs !== marker.birthtimeNs || await readPointer(checkout, ".git") !== locator) return null;
    }

    const git = gitFacts(readBranch(await readPointer(gitDir, "HEAD")), "unavailable");
    signal.throwIfAborted();
    const proof = JSON.stringify([
      [path, checkoutId],
      [gitPath, await gitDir.physicalIdentity()],
      [commonPath, await common.physicalIdentity()],
    ]);
    // Keep the existing checkout ID formula. The marker identity fences publication only.
    const markerIdentity = marker.isFile() ? `${marker.dev}:${marker.ino}:${marker.birthtimeNs}` : null;
    return { identity: JSON.stringify([checkoutId, proof]), markerIdentity, git };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES"].some(code => isFsError(error, code))) return null;
    throw error;
  } finally {
    await Promise.all(directories.map(directory => directory.close()));
  }
}
