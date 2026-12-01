import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, readlink, rename, rm, symlink, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod/v4";
import { FREE_UPGRADE_DATA_LIMIT, FREE_UPGRADE_MAX_OBJECTS } from "@matrix-os/contracts/free-upgrade-transfer";
import { LOCAL_TERMINAL_TOKEN_RELATIVE_PATH } from "../terminal-agent/local-token.js";
import { resolveWithinPrefix } from "../sync/path-validation.js";
import { BlobRef, digest, type UpgradeBlobStore } from "./blob-store.js";

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
export const HomePath = z.string().min(1).max(1024).refine(path =>
  !isAbsolute(path) && !path.includes("\\") && path.split("/").every(part => part && part !== "." && part !== "..")
  && resolveWithinPrefix("upgrade", path).valid);
const Mode = z.number().int().min(0).max(0o777);
export const HomeEntry = z.discriminatedUnion("type", [
  z.strictObject({ path: HomePath, type: z.literal("directory"), mode: Mode }),
  z.strictObject({ path: HomePath, type: z.literal("link"), destination: z.string().min(1).max(1024) }),
  z.strictObject({ path: HomePath, type: z.literal("file"), mode: Mode, fingerprint: z.string().max(128), parts: BlobRef }),
]);
export type HomeEntry = z.infer<typeof HomeEntry>;

const skipNames = [".matrix-home-mirror", ".matrix-version", ".template-manifest.json", ".git-credentials",
  ".ssh", ".gnupg", ".aws", ".pki"];
const skipPaths = ["system/matrix.db", "system/matrix.db-shm", "system/matrix.db-wal", "system/logs",
  ".config/gh/hosts.yml", ".claude/.credentials.json", ".codex/auth.json", ".pi/agent/auth.json",
  ".local/share/opencode/auth.json", LOCAL_TERMINAL_TOKEN_RELATIVE_PATH];
function skip(path: string) {
  return skipPaths.includes(path) || path.split("/").some(part => skipNames.includes(part))
    || path.startsWith("system/logs/");
}

function access(fd: FileHandle, name = "") {
  return name ? `/proc/self/fd/${fd.fd}/${name}` : `/proc/self/fd/${fd.fd}`;
}

export async function inOwnerDirectory<T>(
  root: string, path: string, create: boolean, work: (fd: FileHandle, name: string) => Promise<T>,
): Promise<T> {
  const parts = HomePath.parse(path).split("/");
  let current = await open(root, DIR_FLAGS);
  try {
    for (const part of parts.slice(0, -1)) {
      if (create) {
        await mkdir(access(current, part), { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      }
      const next = await open(access(current, part), DIR_FLAGS);
      await current.close();
      current = next;
    }
    return await work(current, parts.at(-1)!);
  } finally {
    await current.close();
  }
}

function validLink(root: string, path: string, dest: string) {
  const target = resolve(root, dirname(path), dest);
  const inside = relative(root, target);
  return inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

export async function captureHome(root: string, store: UpgradeBlobStore, signal: AbortSignal, allowChangingFiles: boolean, previous: HomeEntry[] = []) {
  const entries: HomeEntry[] = [];
  let total = 0;
  const priorByPath = new Map(previous.map(entry => [entry.path, entry]));
  async function walk(fd: FileHandle, prefix: string, depth: number) {
    if (depth > 64) throw new Error("upgrade_home_depth");
    const dir = await opendir(access(fd));
    for await (const entry of dir) {
      signal.throwIfAborted();
      const path = prefix ? prefix + "/" + entry.name : entry.name;
      if (skip(path)) continue;
      HomePath.parse(path);
      if (entries.length >= FREE_UPGRADE_MAX_OBJECTS) throw new Error("upgrade_home_entry_limit");
      const file = access(fd, entry.name);
      const metadata = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && allowChangingFiles) return null;
        throw error;
      });
      if (!metadata) continue;
      if (metadata.isSymbolicLink()) {
        const destination = await readlink(file);
        if (validLink(root, path, destination)) entries.push({ path, type: "link", destination });
      } else if (metadata.isDirectory()) {
        const child = await open(file, DIR_FLAGS);
        try {
          entries.push({ path, type: "directory", mode: metadata.mode & 0o777 });
          await walk(child, path, depth + 1);
        } finally {
          await child.close();
        }
      } else if (metadata.isFile()) {
        const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const before = await source.stat();
          if (!before.isFile()) throw new Error("upgrade_special_file");
          total += before.size;
          if (total > FREE_UPGRADE_DATA_LIMIT) throw new Error("upgrade_home_size");
          const fingerprint = [before.dev, before.ino, before.size, before.mtimeMs, before.ctimeMs].join(":");
          const prior = priorByPath.get(path);
          if (prior?.type === "file" && prior.fingerprint === fingerprint) {
            entries.push(prior);
            continue;
          }
          const parts = before.size === 0 ? [] : await store.capture(source.createReadStream({
            autoClose: false, signal,
            ...(allowChangingFiles ? { start: 0, end: before.size - 1 } : {}),
          }), before.size);
          const after = await source.stat();
          if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
            if (allowChangingFiles) continue;
            throw new Error("upgrade_home_changed_at_barrier");
          }
          entries.push({ path, mode: before.mode & 0o777, type: "file", fingerprint, parts });
        } finally {
          await source.close();
        }
      }
    }
  }
  const handle = await open(root, DIR_FLAGS);
  try {
    await walk(handle, "", 0);
  } finally {
    await handle.close();
  }
  return entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export async function replaceOwnerFile(
  fd: FileHandle, name: string, contents: AsyncIterable<Buffer>, mode: number, signal: AbortSignal,
) {
  const temp = access(fd, `.matrix-move-${randomUUID()}`);
  const file = await open(temp, "wx", 0o600);
  try {
    for await (const chunk of contents) {
      for (let offset = 0; offset < chunk.length;) {
        signal.throwIfAborted();
        const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset);
        if (bytesWritten === 0) throw new Error("upgrade_file_write_incomplete");
        offset += bytesWritten;
      }
    }
    await file.chmod(mode);
    await file.sync();
    await rename(temp, access(fd, name));
  } finally {
    await file.close();
    await rm(temp, { force: true });
  }
}

export async function restoreHome(
  root: string, next: HomeEntry[], previous: HomeEntry[], store: UpgradeBlobStore, signal: AbortSignal,
) {
  const paths = new Set(next.map(entry => entry.path)); // Bounded by HomeEntry array's manifest cap.
  if (paths.size !== next.length) throw new Error("duplicate_upgrade_home_path");
  // Make warm directories writable in parent-first order before deleting any old files.
  for (const entry of previous) {
    if (entry.type !== "directory" || (entry.mode & 0o700) === 0o700) continue;
    signal.throwIfAborted();
    await inOwnerDirectory(root, entry.path, false, async (fd, name) => {
      const directory = await open(access(fd, name), DIR_FLAGS);
      try {
        await directory.chmod(entry.mode | 0o700);
      } finally {
        await directory.close();
      }
    }).catch((error: NodeJS.ErrnoException) => {
      // A retry can find that this warm directory has already been replaced or removed.
      if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) throw error;
    });
  }
  for (const entry of [...previous].reverse()) {
    if (paths.has(entry.path)) continue;
    await inOwnerDirectory(root, entry.path, false, (fd, name) =>
      rm(access(fd, name), { force: true, recursive: entry.type === "directory" }),
    ).catch((error: NodeJS.ErrnoException) => {
      if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) throw error;
    });
  }
  const priorByPath = new Map(previous.map(entry => [entry.path, entry]));
  for (const entry of next) {
    signal.throwIfAborted();
    if (skip(entry.path)) throw new Error("blocked_upgrade_home_path");
    const prior = priorByPath.get(entry.path);
    await inOwnerDirectory(root, entry.path, true, async (fd, name) => {
      const file = access(fd, name);
      const current = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      const currentType = current?.isDirectory() ? "directory" : current?.isSymbolicLink() ? "link" : current?.isFile() ? "file" : null;
      if (current && currentType !== entry.type) await rm(file, { force: true, recursive: current.isDirectory() });
      if (entry.type === "directory") {
        await mkdir(file, { mode: entry.mode | 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
        const child = await open(file, DIR_FLAGS);
        try {
          await child.chmod(entry.mode | 0o700);
        } finally {
          await child.close();
        }
      } else if (entry.type === "link") {
        if (!validLink(root, entry.path, entry.destination)) throw new Error("unsafe_upgrade_symlink");
        await rm(file, { force: true });
        await symlink(entry.destination, file);
      } else {
        const identical = currentType === "file" && prior?.type === "file" && prior.mode === entry.mode
          && JSON.stringify(prior.parts) === JSON.stringify(entry.parts);
        if (!identical) await replaceOwnerFile(fd, name, store.read(entry.parts, FREE_UPGRADE_DATA_LIMIT), entry.mode, signal);
      }
    });
  }
  for (const entry of [...next].reverse()) {
    if (entry.type !== "directory") continue;
    await inOwnerDirectory(root, entry.path, false, async (fd, name) => {
      const directory = await open(access(fd, name), DIR_FLAGS);
      try {
        await directory.chmod(entry.mode);
      } finally {
        await directory.close();
      }
    });
  }
}

export async function verifyHome(root: string, entries: HomeEntry[], signal: AbortSignal) {
  for (const entry of entries) {
    signal.throwIfAborted();
    await inOwnerDirectory(root, entry.path, false, async (fd, name) => {
      const file = access(fd, name);
      if (entry.type === "directory") {
        const handle = await open(file, DIR_FLAGS);
        try {
          if (((await handle.stat()).mode & 0o777) !== entry.mode) throw new Error("upgrade_directory_mismatch");
        } finally {
          await handle.close();
        }
      } else if (entry.type === "link") {
        if (await readlink(file) !== entry.destination) throw new Error("upgrade_symlink_mismatch");
      } else {
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stats = await handle.stat();
          const size = entry.parts.reduce((sum, part) => sum + part.size, 0);
          if (!stats.isFile() || stats.size !== size || (stats.mode & 0o777) !== entry.mode) throw new Error("upgrade_file_mismatch");
          for (const part of entry.parts) {
            signal.throwIfAborted();
            const bytes = Buffer.alloc(part.size);
            let offset = 0;
            while (offset < bytes.length) {
              const check = await handle.read(bytes, offset, bytes.length - offset, null);
              if (check.bytesRead === 0) throw new Error("upgrade_file_truncated");
              offset += check.bytesRead;
            }
            if (digest(bytes) !== part.hash) throw new Error("upgrade_file_hash_mismatch");
          }
        } finally {
          await handle.close();
        }
      }
    });
  }
}
