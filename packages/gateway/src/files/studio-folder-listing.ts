import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { defaultFilesExclusions } from "@matrix-os/contracts";
import {
  STUDIO_FOLDER_LIST_MAX_ENTRIES, StudioFolderEntryNameSchema, StudioFolderEntrySchema,
  type StudioFolderBrowserErrorCode, type StudioFolderEntry, type StudioListFoldersRequest, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";
import { isFsError, isSupportedGalleryComponent, pinDirectory, type PinnedDirectory } from "../app-gallery/pinned-directory.js";
import { PROTECTED_HOME_PREFIXES, isLexicallyDeniedFileApiPath, resolveWithinHome } from "../path-security.js";
import { withPreviewRepository } from "../studio-source-control/preview-repository.js";

const MAX_DIRECTORY_ENTRIES = 10_000;
const MAX_LISTED_NAMES = 2_500;
const MAX_SNAPSHOTS = 24;
const MAX_CONCURRENT_LISTS = 4;
const MAX_GIT_PROBES = 24;
const SNAPSHOT_TTL_MS = 15_000;
const DEADLINE_MS = 5_000;
const PROTECTED = [...PROTECTED_HOME_PREFIXES, ...defaultFilesExclusions(process.platform)].map(path => path.toLowerCase());

type DirectoryIdentity = Awaited<ReturnType<PinnedDirectory["identity"]>>;
type Snapshot = { names: string[]; limited: boolean; identity: DirectoryIdentity };
type Cursor = { snapshot: Snapshot; key: string; offset: number; expires: number };

function failure(code: StudioFolderBrowserErrorCode): StudioListFoldersResult {
  return { status: "error", code };
}

function denied(home: string, path: string): boolean {
  const lower = path.toLowerCase();
  return lower.split("/").includes(".git") || PROTECTED.some(root => lower === root || lower.startsWith(`${root}/`))
    || isLexicallyDeniedFileApiPath(home, path);
}

function sameDirectory(left: DirectoryIdentity, right: DirectoryIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

async function openFolder(home: string, path: string, signal: AbortSignal): Promise<PinnedDirectory> {
  let directory = await pinDirectory(home);
  try {
    for (const piece of path ? path.split("/") : []) {
      signal.throwIfAborted();
      const parent = directory;
      try {
        directory = await parent.child(piece);
      } catch (error: unknown) {
        if (isFsError(error, "ENOTDIR") && (await lstat(join(parent.path, piece))).isSymbolicLink()) {
          throw Object.assign(new Error("Folder link"), { code: "ELOOP" });
        }
        throw error;
      }
      await parent.close();
    }
    return directory;
  } catch (error: unknown) {
    await directory.close();
    throw error;
  }
}

async function scan(home: string, folder: PinnedDirectory, request: StudioListFoldersRequest, signal: AbortSignal): Promise<Snapshot> {
  const names: string[] = [];
  let scanned = 0;
  let limited = false;
  const entries = await folder.entries();
  for await (const entry of entries) {
    signal.throwIfAborted();
    if (++scanned > MAX_DIRECTORY_ENTRIES) { limited = true; break; }
    if (!entry.isDirectory() || (!request.includeHidden && entry.name.startsWith(".")) || !StudioFolderEntryNameSchema.safeParse(entry.name).success) continue;
    const path = request.path ? `${request.path}/${entry.name}` : entry.name;
    if (denied(home, path)) continue;
    if (names.length === MAX_LISTED_NAMES) { limited = true; break; }
    names.push(entry.name);
  }
  return { names: names.sort(), limited, identity: await folder.identity() };
}

async function linkedRepoRoot(home: string, checkout: string, folder: PinnedDirectory): Promise<string | null> {
  const file = await folder.readFile(".git", 4_096, { singleLink: true });
  const text = new TextDecoder("utf-8", { fatal: true }).decode(file);
  const location = /^gitdir: ([^\0\r\n]+)\r?\n?$/.exec(text)?.[1];
  if (!location) return null;
  const worktrees = dirname(resolve(checkout, location));
  const common = dirname(worktrees);
  const root = dirname(common);
  const path = relative(home, root).split(sep).join("/");
  return basename(worktrees) === "worktrees" && basename(common) === ".git"
    && path && resolveWithinHome(home, root) && !denied(home, path) ? root : null;
}

async function describePage(home: string, folder: PinnedDirectory, path: string, names: readonly string[], signal: AbortSignal): Promise<StudioFolderEntry[]> {
  let gitBudget = MAX_GIT_PROBES;
  const results: StudioFolderEntry[] = [];
  for (const name of names) {
    signal.throwIfAborted();
    const entry: StudioFolderEntry = { name, isDir: true, isGitRepo: false };
    let child: PinnedDirectory | undefined;
    try {
      child = await folder.child(name);
      if (gitBudget > 0) {
        const gitDir = await lstat(join(child.path, ".git"));
        if (gitDir.isFile() || gitDir.isDirectory()) {
          gitBudget -= 1;
          const checkout = join(home, path, name);
          const repository = gitDir.isDirectory() ? checkout : await linkedRepoRoot(home, checkout, child);
          if (repository) {
            const pinned = await child.identity();
            const fact = await withPreviewRepository(checkout, repository, async (current) => ({
              name, isDir: true, isGitRepo: sameDirectory(pinned, await current.checkout.identity()),
              ...(current.branch ? { branch: current.branch } : {}),
            }));
            const verified = StudioFolderEntrySchema.safeParse(fact);
            if (verified.success) Object.assign(entry, verified.data);
          }
        }
      }
      results.push(entry);
    } catch (error: unknown) {
      // An absent or broken Git marker leaves a normal folder. A removed or replaced child is omitted.
      if (child) results.push(entry);
      if (!isFsError(error, "ENOENT") && !isFsError(error, "ENOTDIR") && !isFsError(error, "ELOOP")) {
        console.warn("[studio-folder-listing] folder metadata unavailable", error instanceof Error ? error.name : typeof error);
      }
    } finally { await child?.close(); }
  }
  return results;
}

function readFailure(error: unknown): StudioListFoldersResult {
  if (isFsError(error, "ENOENT")) return failure("not_found");
  if (isFsError(error, "ENOTDIR")) return failure("not_directory");
  if (isFsError(error, "ELOOP")) return failure("invalid_path");
  if (isFsError(error, "EACCES") || isFsError(error, "EPERM")) return failure("permission_denied");
  console.warn("[studio-folder-listing] listing unavailable", error instanceof Error ? error.name : typeof error);
  return failure("unavailable");
}

export function createStudioFolderListing(home: string) {
  const cursors = new Map<string, Cursor>();
  let active = 0;
  return async (request: StudioListFoldersRequest, binding: string, requestSignal: AbortSignal): Promise<StudioListFoldersResult> => {
    if (!resolveWithinHome(home, request.path) || (request.path && !request.path.split("/").every(isSupportedGalleryComponent))) {
      return failure("invalid_path");
    }
    if (denied(home, request.path)) return failure("permission_denied");
    if (active >= MAX_CONCURRENT_LISTS) return failure("unavailable");
    const key = JSON.stringify([binding, request.computerId, request.path, request.includeHidden === true]);
    const now = Date.now();
    for (const [id, cursor] of cursors) if (cursor.expires <= now) cursors.delete(id);
    const cursor = request.cursor ? cursors.get(request.cursor) : undefined;
    if (request.cursor && cursor?.key !== key) return failure("invalid_cursor");
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(DEADLINE_MS)]);
    let folder: PinnedDirectory | undefined;
    active += 1;
    try {
      signal.throwIfAborted();
      folder = await openFolder(home, request.path, signal);
      const snapshot = cursor?.snapshot ?? await scan(home, folder, request, signal);
      if (!sameDirectory(snapshot.identity, await folder.identity())) return failure("target_changed");
      const offset = cursor?.offset ?? 0;
      const next = offset + STUDIO_FOLDER_LIST_MAX_ENTRIES;
      const entries = await describePage(home, folder, request.path, snapshot.names.slice(offset, next), signal);
      signal.throwIfAborted();
      let current: PinnedDirectory | undefined;
      try {
        current = await openFolder(home, request.path, signal);
        if (!sameDirectory(snapshot.identity, await current.identity())) return failure("target_changed");
      } catch (error: unknown) {
        if (["ENOENT", "ENOTDIR", "ELOOP"].some(code => isFsError(error, code))) return failure("target_changed");
        throw error;
      } finally { await current?.close(); }
      let nextCursor: string | undefined;
      if (next < snapshot.names.length) {
        nextCursor = randomBytes(18).toString("base64url");
        cursors.set(nextCursor, { snapshot, key, offset: next, expires: Date.now() + SNAPSHOT_TTL_MS });
        if (cursors.size > MAX_SNAPSHOTS) cursors.delete(cursors.keys().next().value!);
      }
      if (request.cursor) cursors.delete(request.cursor);
      return {
        status: "ok", computerId: request.computerId, path: request.path, entries,
        truncated: snapshot.limited || nextCursor !== undefined, ...(nextCursor ? { nextCursor } : {}),
      };
    } catch (error: unknown) {
      return signal.aborted ? failure("timeout") : readFailure(error);
    } finally {
      try { await folder?.close(); } finally { active -= 1; }
    }
  };
}
