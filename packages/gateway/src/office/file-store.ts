import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appFileVersion } from "@matrix-os/contracts/app-files";
import { AppFileError } from "../app-files/errors.js";
import { hasSymlinkComponent, lstatOrNull, resolveExistingAppFilePath, resolveWritableAppFilePath } from "../app-files/paths.js";
import { unguardedProjectWrite, type ProjectWriteGuard } from "../app-files/project-write-fence.js";
import { modifiedAtFromMs } from "../app-files/read-ops.js";
import { withOwnerFileMutation, withOwnerFilePublishLock } from "../owner-file-mutations.js";
import { isLexicallyDeniedFileApiPath, isProtectedHomeSubpath, resolveWithinHome } from "../path-security.js";
import type { OfficeDeadline } from "./deadline.js";
import { OfficeDocumentError, errnoCode } from "./errors.js";

/** Prefix of the temporary file a save publishes from, in the target's directory. */
export const OFFICE_TEMP_PREFIX = ".matrix-office-";

export interface OfficeFileStoreOptions {
  homePath: string;
  maxFileBytes: number;
  /** Runs after an edit is computed and before the version check and publish. A test seam for racing saves. */
  beforeCommit?: (absolutePath: string) => Promise<void>;
  /** The collaboration project fence; a save into a shared or mid-transition project is refused. */
  writeGuard?: ProjectWriteGuard;
}

export interface LoadedOfficeFile {
  path: string;
  absolutePath: string;
  bytes: Uint8Array;
  version: string;
}

export interface CommittedOfficeFile {
  path: string;
  version: string;
  size: number;
  modifiedAt: string;
}

/** Runs an async App Files resolver and answers its refusal in the document service's codes. */
async function resolvePath(resolver: () => Promise<string>): Promise<string> {
  try { return await resolver(); }
  catch (error: unknown) {
    if (error instanceof AppFileError) throw new OfficeDocumentError(error.code, error.reason ?? error.code);
    throw error;
  }
}

/** True when `after` is still the exact file `before` described: same inode, size, content and metadata times. */
function sameFile(before: BigIntStats, after: BigIntStats | null): boolean {
  return after !== null && after.isFile()
    && after.dev === before.dev && after.ino === before.ino && after.size === before.size
    && after.mtimeNs === before.mtimeNs && after.ctimeNs === before.ctimeNs;
}

async function removeTemp(path: string): Promise<void> {
  try { await rm(path, { force: true }); }
  catch (error: unknown) {
    console.warn("[office-documents] temp cleanup failed", { errno: errnoCode(error) });
  }
}

/**
 * Owner files for the document service. Paths are home-relative and already
 * syntax-checked by the contract schemas. Protected subtrees (dot
 * directories, `system`, `agents`) are forbidden, denied subtrees answer as
 * missing, and any symlink on the way is refused. Every filesystem check is
 * async, so a slow disk never blocks other gateway requests.
 */
export class OfficeFileStore {
  constructor(private readonly options: OfficeFileStoreOptions) {}

  /** 503 unless the configured home is an existing directory. */
  async assertAvailable(): Promise<void> {
    // The configured home may itself be a link; follow it once here. Links below it are still refused.
    let info;
    try { info = await stat(this.options.homePath); }
    catch (error: unknown) {
      if (errnoCode(error) !== "ENOENT") throw error;
      info = null;
    }
    if (!info || !info.isDirectory()) throw new OfficeDocumentError("unavailable", "home path missing");
  }

  /** Syntax-only checks; the async resolvers then walk the path for symlinks and the real home. */
  private guard(path: string): void {
    const { homePath } = this.options;
    const resolved = resolveWithinHome(homePath, path);
    if (!resolved) throw new OfficeDocumentError("invalid_request", "outside home");
    if (isProtectedHomeSubpath(homePath, resolved)) throw new OfficeDocumentError("forbidden", "protected path");
    if (isLexicallyDeniedFileApiPath(homePath, path)) throw new OfficeDocumentError("not_found", "denied path");
  }

  async resolveExisting(path: string): Promise<string> {
    this.guard(path);
    return resolvePath(() => resolveExistingAppFilePath(this.options.homePath, path));
  }

  async resolveWritable(path: string): Promise<string> {
    this.guard(path);
    return resolvePath(() => resolveWritableAppFilePath(this.options.homePath, path));
  }

  /** Reads a whole regular file of at most `maxFileBytes`, with the version of exactly those bytes. */
  async read(path: string): Promise<LoadedOfficeFile> {
    const absolutePath = await this.resolveExisting(path);
    let handle;
    try {
      // O_NONBLOCK: a named pipe with no writer must not hold the open; the regular-file check follows on the handle.
      handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error: unknown) {
      if (errnoCode(error) === "ELOOP") throw new OfficeDocumentError("forbidden", "symlink");
      throw error;
    }
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile()) throw new OfficeDocumentError("invalid_request", "not a regular file");
      if (before.size > BigInt(this.options.maxFileBytes)) throw new OfficeDocumentError("too_large");
      const bytes = new Uint8Array(await handle.readFile());
      const after = await handle.stat({ bigint: true });
      const version = appFileVersion(before.size, before.mtimeNs);
      if (BigInt(bytes.byteLength) !== after.size || appFileVersion(after.size, after.mtimeNs) !== version) {
        throw new OfficeDocumentError("version_conflict", "file changed during read");
      }
      return { path, absolutePath, bytes, version };
    } finally {
      await handle.close();
    }
  }

  /** The current version of a file, or null when it does not exist. */
  async currentVersion(absolutePath: string): Promise<string | null> {
    const info = await lstatOrNull(absolutePath, true);
    if (!info) return null;
    if (!info.isFile()) throw new OfficeDocumentError(info.isSymbolicLink() ? "forbidden" : "invalid_request", "not a regular file");
    return appFileVersion(info.size, info.mtimeNs);
  }

  /**
   * Atomic save with a version check. `expectedVersion` is the version the
   * edit was computed from; `null` means the file must not exist yet. The
   * compare, the temp write and the publish run inside the owner file
   * mutation guard, so a newer save is never overwritten, and inside the
   * project write fence, like every owner file route. The re-check and the
   * publish run under the owner file lock the sync daemon and home mirror also
   * take, so a copy another process saved during the temp write is a conflict
   * rather than overwritten. With a `deadline`, a
   * save whose caller stopped waiting while it queued for the guards or
   * wrote the temp file answers `busy` and publishes nothing.
   */
  async commit(path: string, bytes: Uint8Array, expectedVersion: string | null, deadline?: OfficeDeadline): Promise<CommittedOfficeFile> {
    if (bytes.byteLength > this.options.maxFileBytes) throw new OfficeDocumentError("too_large", "result too large");
    const target = await this.resolveWritable(path);
    if (this.options.beforeCommit) await this.options.beforeCommit(target);
    const guard = this.options.writeGuard ?? unguardedProjectWrite;
    return withOwnerFileMutation(this.options.homePath, () => guard([path], async () => {
      deadline?.check("the save");
      const parent = await this.ensureParent(path, target);
      const current = await lstatOrNull(target, true);
      if (current && !current.isFile()) {
        throw new OfficeDocumentError(current.isSymbolicLink() ? "forbidden" : "invalid_request", "target is not a regular file");
      }
      if (expectedVersion === null) {
        if (current) throw new OfficeDocumentError("file_exists");
      } else if (!current) {
        throw new OfficeDocumentError("version_conflict", "file removed");
      } else if (appFileVersion(current.size, current.mtimeNs) !== expectedVersion) {
        throw new OfficeDocumentError("version_conflict", "version mismatch");
      }

      const temp = join(parent, `${OFFICE_TEMP_PREFIX}${randomUUID()}.tmp`);
      let published = false;
      // The published version is read while the lock is held, so it names this save, not a later writer's.
      let written = null as BigIntStats | null;
      try {
        // A replace starts the temp file private and gives it the target's
        // permissions only once the bytes are written, so a reader the target
        // shuts out cannot open the temp copy in between. A new file is
        // published as this inode, so its umask-limited mode is the final one.
        const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, current ? 0o600 : 0o644);
        try {
          await handle.writeFile(bytes);
          if (current) await handle.chmod(Number(current.mode) & 0o7777);
          await handle.sync();
        } finally {
          await handle.close();
        }
        // The sync daemon and the home mirror take the same file lock around
        // their own check and replace. Holding it, check the target again and
        // publish, so a copy they saved meanwhile wins and one arriving now
        // waits and then sees this save.
        await withOwnerFilePublishLock(this.options.homePath, target, async (lock) => {
          deadline?.check("publishing the save");
          if (expectedVersion === null) {
            // A lock taken over meanwhile means another writer may be publishing: write nothing.
            await lock.assertHeld();
            try { await link(temp, target); }
            catch (error: unknown) {
              if (errnoCode(error) === "EEXIST") throw new OfficeDocumentError("file_exists", "created concurrently");
              throw error;
            }
            written = await lstat(target, { bigint: true });
          } else {
            if (!current || !sameFile(current, await lstatOrNull(target, true))) {
              throw new OfficeDocumentError("version_conflict", "file changed during write");
            }
            await lock.assertHeld();
            await rename(temp, target);
            published = true;
            written = await lstat(target, { bigint: true });
          }
        });
      } finally {
        // After a link the temp name is a second hard link; it always goes.
        if (!published) await removeTemp(temp);
      }

      if (!written) throw new OfficeDocumentError("unavailable", "published file not read");
      return {
        path,
        version: appFileVersion(written.size, written.mtimeNs),
        size: Number(written.size),
        modifiedAt: modifiedAtFromMs(written.mtimeMs),
      };
    }));
  }

  private async ensureParent(path: string, target: string): Promise<string> {
    const parent = dirname(target);
    const info = await lstatOrNull(parent);
    if (info) {
      if (!info.isDirectory()) throw new OfficeDocumentError("invalid_request", "parent is not a directory");
      return parent;
    }
    await mkdir(parent, { recursive: true });
    // Another process could have planted a link between the check and mkdir.
    const slash = path.lastIndexOf("/");
    if (slash > 0 && await hasSymlinkComponent(this.options.homePath, path.slice(0, slash))) {
      throw new OfficeDocumentError("forbidden", "symlink");
    }
    return parent;
  }
}
