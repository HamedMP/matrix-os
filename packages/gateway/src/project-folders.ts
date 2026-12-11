// Exclusive owner-folder creation for the Desktop add-project flow. Matrix
// registry metadata lives separately in system/projects; projects/<name> is
// therefore an ordinary owner workspace and may be selected or created.
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { z } from "zod/v4";
import { PROJECT_SLUG_REGEX } from "./project-registry.js";
import { validateGitHubUrl } from "./github-project-clone.js";
import { canonicalProjectFolder, eligibleFolderPath } from "./project-folder-path.js";
import { isFsError, pinDirectory, type PinnedDirectory } from "./app-gallery/pinned-directory.js";
import { createPrivateStage } from "./app-gallery/filesystem.js";
import { defaultFilesExclusions } from "./files-root.js";
import { withOwnerFileMutation, withOwnerFilePublishLock } from "./owner-file-mutations.js";
import type { RuntimeIdentity } from "./chat/expected-target.js";
import {
  containsDeniedFileApiPath,
  filesRootExclusionPaths,
  isDeniedFileApiPath,
  isProtectedHomeSubpath,
  resolveWithinHome,
} from "./path-security.js";
import { atomicCreateJson, readJsonFile, withProjectLock, type OwnerScope } from "./state-ops.js";
import { restoreWithoutReplacing } from "./trash-restore.js";

type Result<T> = { ok: true; status?: number } & T;
type Failure = { ok: false; status: number; error: { code: string; message: string } };

const FolderNameSchema = z.string().trim().regex(PROJECT_SLUG_REGEX);
const ParentSchema = z.string().trim().min(1).max(1024);
const ClientRequestIdSchema = z.string().min(5).max(132).regex(/^req_[A-Za-z0-9_-]+$/);

interface FolderRequestReceipt {
  fingerprint: string;
  path: string;
  ownerScope: OwnerScope;
  createdAt: string;
  directory?: { parent: string; child: string };
}

interface CreateFolderInput {
  name: string;
  parent?: string;
  clientRequestId?: string;
  ownerScope?: OwnerScope;
}

const MAX_FOLDER_REQUEST_RECEIPTS = 256;
const FOLDER_REQUEST_RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

function failure(status: number, code: string, message: string): Failure {
  return { ok: false, status, error: { code, message } };
}

function toHomeRelative(homePath: string, target: string): string {
  return relative(homePath, target).split(sep).join("/");
}

async function directoryIdentity(path: string, pinned = false): Promise<string | null> {
  try {
    const info = await (pinned ? stat : lstat)(path, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null;
  } catch (error) {
    if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR")) return null;
    throw error;
  }
}

const BROWSER_STAGE_CHILD = "folder";

/** Use the existing owner-mutation staging root. Public file APIs cannot address it. */
async function withStagedBrowserFolder<T>(homePath: string, use: (stage: PinnedDirectory, identity: string) => Promise<T>): Promise<T> {
  const home = await pinDirectory(homePath);
  try {
    const stage = await createPrivateStage(home);
    try {
      const child = await stage.directory.createChild(BROWSER_STAGE_CHILD);
      let identity: string | null = null;
      try {
        identity = await directoryIdentity(child.path, true);
        if (identity === null) throw new Error("Folder staging identity unavailable");
        return await use(stage.directory, identity);
      } finally {
        const path = `${stage.directory.path}/${BROWSER_STAGE_CHILD}`;
        try {
          if (identity !== null && await directoryIdentity(path) === identity) await rmdir(path);
        } catch (error) {
          if (!isFsError(error, "ENOENT") && !isFsError(error, "ENOTEMPTY")) throw error;
        } finally { await child.close(); }
      }
    } finally { await stage.release(); }
  } finally { await home.close(); }
}

function subprocessDirectory(directory: PinnedDirectory): string {
  // The exclusive rename helper opens its final path component with O_NOFOLLOW.
  // Use the owning process's retained descriptor as an ancestor of that open.
  return `/proc/${process.pid}/fd/${basename(directory.path)}/.`;
}

export function createProjectFolders(options: { homePath: string }) {
  const homePath = resolve(options.homePath);

  function receiptPath(clientRequestId: string): string {
    return join(homePath, "system", "project-folder-requests", `${clientRequestId}.json`);
  }

  async function pruneReceipts(): Promise<void> {
    const root = join(homePath, "system", "project-folder-requests");
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    const files: Array<{ path: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const path = join(root, entry.name);
      let stats;
      try {
        stats = await lstat(path);
      } catch (err: unknown) {
        if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw err;
      }
      if (stats.isSymbolicLink() || !stats.isFile()) continue;
      files.push({ path, mtimeMs: stats.mtimeMs });
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const expiredBefore = Date.now() - FOLDER_REQUEST_RECEIPT_TTL_MS;
    const overflow = Math.max(0, files.length - MAX_FOLDER_REQUEST_RECEIPTS + 1);
    await Promise.all(files.map(async (file, index) => {
      if (file.mtimeMs < expiredBefore || index < overflow) await rm(file.path, { force: true });
    }));
  }

  async function readReceipt(clientRequestId: string): Promise<FolderRequestReceipt | null> {
    try {
      const receipt = await readJsonFile<FolderRequestReceipt>(receiptPath(clientRequestId));
      const valid = typeof receipt.fingerprint === "string"
        && typeof receipt.path === "string"
        && typeof receipt.createdAt === "string"
        && (receipt.ownerScope?.type === "user" || receipt.ownerScope?.type === "org")
        && typeof receipt.ownerScope.id === "string";
      if (!valid) return null;

      const createdAtMs = Date.parse(receipt.createdAt);
      if (!Number.isFinite(createdAtMs) || createdAtMs <= Date.now() - FOLDER_REQUEST_RECEIPT_TTL_MS) {
        await rm(receiptPath(clientRequestId), { force: true });
        return null;
      }
      return receipt;
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") return null;
      if (err instanceof SyntaxError) return null;
      throw err;
    }
  }

  async function receiptTargetExists(path: string): Promise<boolean> {
    const target = resolveWithinHome(homePath, path);
    if (!target) return false;
    try {
      return (await lstat(target)).isDirectory();
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
  }

  async function reconcileReceipt(
    clientRequestId: string,
    fingerprint: string,
  ): Promise<Result<{ path: string }> | null> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const receipt = await readReceipt(clientRequestId);
      if (receipt?.fingerprint === fingerprint && await receiptTargetExists(receipt.path)) {
        return { ok: true, status: 200, path: receipt.path };
      }
      await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 25));
    }
    return null;
  }

  // Creates the owner workspace at projects/<name> atomically: mkdir without recursive fails
  // with EEXIST when the slug slot is taken, so a conflict can never
  // overwrite an existing project. Matrix registry state lives in system.
  async function createRegistryFolder(name: string): Promise<Result<{ path: string }> | Failure> {
    const projectsRoot = join(homePath, "projects");
    const slotPath = join(projectsRoot, name);
    try {
      await mkdir(projectsRoot, { recursive: true });
      await mkdir(slotPath);
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "EEXIST") {
        return failure(409, "folder_conflict", "A folder with that name already exists");
      }
      console.warn("[project-folders] Failed to create project slot:", err instanceof Error ? err.message : err);
      return failure(500, "folder_create_failed", "The folder could not be created");
    }
    return { ok: true, status: 201, path: toHomeRelative(homePath, slotPath) };
  }

  async function createNestedFolder(name: string, parent: string): Promise<Result<{ path: string }> | Failure> {
    if (!ParentSchema.safeParse(parent).success) {
      return failure(400, "invalid_parent", "Parent folder is invalid");
    }
    const resolvedParent = resolveWithinHome(homePath, parent);
    if (!resolvedParent) {
      return failure(400, "invalid_parent", "Parent folder is invalid");
    }
    let realParent: string;
    let realHome: string;
    try {
      const stats = await lstat(resolvedParent);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        return failure(400, "invalid_parent", "Parent folder is invalid");
      }
      [realParent, realHome] = await Promise.all([realpath(resolvedParent), realpath(homePath)]);
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
        return failure(400, "invalid_parent", "Parent folder is invalid");
      }
      console.warn("[project-folders] Failed to inspect parent:", err instanceof Error ? err.message : err);
      return failure(400, "invalid_parent", "Parent folder is invalid");
    }
    if (realParent === realHome) {
      return failure(400, "invalid_parent", "Parent folder is invalid");
    }
    // Check the lexical path AND the fully resolved path against the same
    // rules so a symlinked ancestor cannot alias a protected subtree. The
    // Matrix-owned registry state lives under system/projects. The owner may
    // create ordinary workspaces under projects, while system/agents and
    // denied browser state remain protected.
    for (const candidate of [
      { base: homePath, path: resolvedParent },
      { base: realHome, path: realParent },
    ]) {
      const target = join(candidate.path, name);
      if (
        isProtectedHomeSubpath(candidate.base, target)
        || containsDeniedFileApiPath(candidate.base, target)
        || isDeniedFileApiPath(candidate.base, toHomeRelative(candidate.base, target))
      ) {
        return failure(400, "invalid_parent", "Parent folder is invalid");
      }
    }
    const target = join(realParent, name);
    try {
      await mkdir(target);
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "EEXIST") {
        return failure(409, "folder_conflict", "A folder with that name already exists");
      }
      console.warn("[project-folders] Failed to create folder:", err instanceof Error ? err.message : err);
      return failure(500, "folder_create_failed", "The folder could not be created");
    }
    // The home itself may be symlinked (macOS /var -> /private/var), so the
    // logical home-relative path is computed against the resolved home.
    return { ok: true, status: 201, path: toHomeRelative(realHome, target) };
  }

  async function createFolderUnlocked(input: CreateFolderInput): Promise<Result<{ path: string }> | Failure> {
    if (!FolderNameSchema.safeParse(input.name).success) {
      return failure(400, "invalid_folder_name", "Folder name is invalid");
    }
    const parent = input.parent?.trim().replace(/\/+$/, "");
    if (input.clientRequestId && !ClientRequestIdSchema.safeParse(input.clientRequestId).success) {
      return failure(400, "invalid_request", "Folder request is invalid");
    }
    const ownerScope = input.ownerScope ?? { type: "user" as const, id: "local" };
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ name: input.name, parent: parent || "projects", ownerScope }))
      .digest("hex");
    return withFolderReceipt(input.clientRequestId, ownerScope, fingerprint, () =>
      !parent || parent === "projects" ? createRegistryFolder(input.name) : createNestedFolder(input.name, parent)
    );
  }

  async function withFolderReceipt(
    clientRequestId: string | undefined,
    ownerScope: OwnerScope,
    fingerprint: string,
    create: () => Promise<Result<{ path: string; cleanup?: () => Promise<void> }> | Failure>,
  ): Promise<Result<{ path: string }> | Failure> {
    if (clientRequestId) {
      const receipt = await readReceipt(clientRequestId);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) {
          return failure(409, "request_conflict", "Folder request conflicts with an earlier request");
        }
        if (await receiptTargetExists(receipt.path)) {
          return { ok: true, status: 200, path: receipt.path };
        }
        await rm(receiptPath(clientRequestId), { force: true });
      }
      // Preserve an existing replay receipt even when the store is at its
      // cap; reserve room only for a genuinely new receipt.
      await pruneReceipts();
    }

    const result = await create();
    if (!result.ok) {
      if (clientRequestId && result.error.code === "folder_conflict") {
        const reconciled = await reconcileReceipt(clientRequestId, fingerprint);
        if (reconciled) return reconciled;
      }
      return result;
    }
    if (!clientRequestId) return result;

    const published = await atomicCreateJson(receiptPath(clientRequestId), {
      fingerprint,
      path: result.path,
      ownerScope,
      createdAt: new Date().toISOString(),
    } satisfies FolderRequestReceipt);
    if (published) return result;
    const receipt = await readReceipt(clientRequestId);
    if (receipt?.fingerprint === fingerprint && receipt.path === result.path) {
      return { ok: true, status: 200, path: receipt.path };
    }
    const createdTarget = resolveWithinHome(homePath, result.path);
    if (createdTarget && result.cleanup) await result.cleanup();
    else if (createdTarget) await rm(createdTarget, { recursive: true, force: true });
    return failure(409, "request_conflict", "Folder request conflicts with an earlier request");
  }

  async function cloneFolder(
    input: { url: string; parentFolder: string; name: string; clientRequestId: string; ownerScope: OwnerScope },
    clone: (url: string, destination: string, cwd: string) => Promise<void>,
  ): Promise<Result<{ path: string }> | Failure> {
    const repo = validateGitHubUrl(input.url);
    if (!repo.ok) return failure(400, repo.code, repo.message);
    if (!PROJECT_SLUG_REGEX.test(input.name)) {
      return failure(400, "invalid_folder_name", "Folder name is invalid");
    }
    const parent = await canonicalProjectFolder(homePath, input.parentFolder, input.parentFolder === "");
    if (!parent || !eligibleFolderPath(parent.home, join(parent.directory, input.name))) {
      return failure(400, "invalid_parent", "Parent folder is invalid");
    }
    const path = [parent.path, input.name].filter(Boolean).join("/");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ kind: "clone", repository: repo.htmlUrl, path, ownerScope: input.ownerScope }))
      .digest("hex");
    return withProjectLock(`folder-request:${homePath}:${input.clientRequestId}`, () =>
      withFolderReceipt(input.clientRequestId, input.ownerScope, fingerprint, async () => {
        const target = join(parent.directory, input.name);
        try {
          await mkdir(target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            return failure(409, "folder_conflict", "A folder with that name already exists");
          }
          console.warn("[clone-folder] Failed to reserve destination", (error as Error).name);
          return failure(502, "clone_failed", "Repository clone failed");
        }
        const reservation = await lstat(target);
        const isCurrentTarget = async (identity: { dev: number; ino: number }) => {
          try {
            const current = await lstat(target);
            return current.dev === identity.dev && current.ino === identity.ino;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
            throw error;
          }
        };
        let staging: string | undefined;
        try {
          staging = await mkdtemp(join(parent.directory, ".matrix-clone-"));
          const checkout = join(staging, "checkout");
          await clone(repo.htmlUrl, checkout, staging);
          if (!await isCurrentTarget(reservation)) return failure(409, "folder_conflict", "The destination folder changed");
          const checkoutIdentity = await lstat(checkout);
          await rename(checkout, target);
          return { ok: true, status: 201, path, cleanup: async () => {
            if (await isCurrentTarget(checkoutIdentity)) await rm(target, { recursive: true, force: true });
          } };
        } catch (error) {
          console.warn("[clone-folder] Clone failed", (error as Error).name);
          return failure(502, "clone_failed", "Repository clone failed");
        } finally {
          if (staging) await rm(staging, { recursive: true, force: true });
          if (await isCurrentTarget(reservation)) {
            try { await rmdir(target); }
            catch (error) {
              if (!["ENOENT", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            }
          }
        }
      })
    );
  }

  async function createBrowserFolder(input: Required<CreateFolderInput> & {
    runtime: RuntimeIdentity;
    signal: AbortSignal;
  }): Promise<Result<{ path: string }> | Failure> {
    const { name, parent, clientRequestId, ownerScope, runtime, signal } = input;
    const path = `${parent}/${name}`;
    const excluded = [...defaultFilesExclusions(process.platform), ...filesRootExclusionPaths(homePath)];
    const relativePath = path.toLowerCase();
    if (excluded.some((entry) => relativePath === entry.toLowerCase() || relativePath.startsWith(`${entry.toLowerCase()}/`))) {
      return failure(403, "permission_denied", "This folder is protected");
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ kind: "studio-folder-browser", path, ownerScope, runtime }))
      .digest("hex");
    const receiptFile = receiptPath(clientRequestId);
    const changed = () => failure(409, "target_changed", "This folder changed. Reopen it and try again");
    try {
      return await withOwnerFileMutation(homePath, () => withOwnerFilePublishLock(homePath, receiptFile, async (lock) => {
        signal.throwIfAborted();
        const receipt = await readReceipt(clientRequestId);
        if (receipt && receipt.fingerprint !== fingerprint) {
          return failure(409, "request_conflict", "Folder request conflicts with an earlier request");
        }
        const selected = await canonicalProjectFolder(homePath, parent);
        if (!selected || selected.path !== parent || !eligibleFolderPath(selected.home, join(selected.directory, name))) {
          return receipt ? changed() : failure(400, "invalid_path", "Choose an existing folder on this computer");
        }
        const parentHandle = await pinDirectory(selected.directory);
        try {
          const parentId = await directoryIdentity(parentHandle.path, true);
          const childPath = join(selected.directory, name);
          const parentIsCurrent = async () => {
            const current = await canonicalProjectFolder(homePath, parent);
            return parentId !== null && current?.directory === selected.directory && current.path === parent
              && await directoryIdentity(current.directory) === parentId;
          };
          if (receipt) {
            const childId = await directoryIdentity(childPath);
            return await parentIsCurrent() && childId !== null && receipt.path === path && receipt.directory?.parent === parentId
              && receipt.directory.child === childId ? { ok: true, status: 200, path } : changed();
          }

          await pruneReceipts();
          if (parentId === null) return changed();
          return await withStagedBrowserFolder(selected.home, async (stage, childId) => {
            const childIsCurrent = async () => await parentIsCurrent()
              && await directoryIdentity(childPath) === childId;
            await lock.assertHeld();
            if (!await parentIsCurrent()) return changed();
            signal.throwIfAborted();
            const moved = await restoreWithoutReplacing(
              subprocessDirectory(parentHandle), BROWSER_STAGE_CHILD, name, subprocessDirectory(stage),
            );
            if (!moved) return failure(409, "folder_conflict", "A folder with that name already exists");
            await lock.assertHeld();
            if (!await childIsCurrent()) return changed();
            const published = await atomicCreateJson(receiptFile, {
              fingerprint, path, ownerScope, createdAt: new Date().toISOString(), directory: { parent: parentId, child: childId },
            } satisfies FolderRequestReceipt);
            if (!published) return failure(409, "request_conflict", "Folder request changed");
            return await childIsCurrent() ? { ok: true, status: 201, path } : changed();
          });
        } finally { await parentHandle.close(); }
      }));
    } catch (error) {
      if (isFsError(error, "EEXIST")) return failure(409, "folder_conflict", "A folder with that name already exists");
      if (isFsError(error, "EACCES") || isFsError(error, "EPERM")) return failure(403, "permission_denied", "This folder is protected");
      if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR") || isFsError(error, "ELOOP")) return changed();
      console.warn("[project-folders] Bound folder create unavailable", error instanceof Error ? error.name : "UnknownError");
      return failure(503, "unavailable", "The computer could not create the folder");
    }
  }

  return {
    cloneFolder,
    createBrowserFolder,
    async createFolder(input: CreateFolderInput): Promise<Result<{ path: string }> | Failure> {
      if (!input.clientRequestId || !ClientRequestIdSchema.safeParse(input.clientRequestId).success) {
        return createFolderUnlocked(input);
      }
      // Receipt expiry is a read/remove/replace sequence. Serialize it by
      // request ID so a delayed cleanup cannot unlink a newer receipt written
      // by an overlapping retry in this gateway process.
      return withProjectLock(
        `folder-request:${homePath}:${input.clientRequestId}`,
        () => createFolderUnlocked(input),
      );
    },
  };
}
