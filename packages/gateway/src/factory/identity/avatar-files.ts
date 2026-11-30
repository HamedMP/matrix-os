/**
 * Uploaded employee avatars on the owner's computer
 * (`~/system/factory/avatars/<employee id>.<png|jpeg|webp>`). Writes are
 * atomic (exclusive temp file, then rename) and leave one image per employee;
 * temp files a crash left behind are swept when the next avatar is written
 * and on a recurring timer (`start`/`stop`, cleared on shutdown).
 * Employee ids are validated by the route; the path is still checked to stay
 * inside the avatars directory.
 */
import { lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { EmployeeIdSchema, FACTORY_AVATAR_MAX_BYTES, FactoryAvatarTypeSchema, type FactoryAvatarType } from "@matrix-os/contracts/factory";
import { resolveWithinHome } from "../../path-security.js";

export const FACTORY_AVATAR_DIR = "system/factory/avatars";
const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
const SWEEP_MAX_ENTRIES = 1000;
export const FACTORY_AVATAR_SWEEP_INTERVAL_MS = 30 * 60 * 1000;

export interface FactoryAvatarFiles {
  write(employeeId: string, type: FactoryAvatarType, bytes: Uint8Array): Promise<void>;
  /** The stored image, or null when there is none. */
  read(employeeId: string, type: FactoryAvatarType): Promise<Buffer | null>;
  remove(employeeId: string): Promise<void>;
  /** Remove temp files older than an hour now and every `intervalMs` until `stop`. */
  start(options?: { intervalMs?: number }): void;
  stop(): void;
}

const isMissing = (error: unknown) => Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "ENOENT");

export function createFactoryAvatarFiles(options: { homePath: string; now?: () => number; log?: (message: string) => void }): FactoryAvatarFiles {
  const dir = resolveWithinHome(options.homePath, FACTORY_AVATAR_DIR);
  if (!dir) throw new Error("Factory avatar directory is outside the home");
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[factory-avatars] ${message}`));

  function pathFor(employeeId: string, type: FactoryAvatarType): string {
    const id = EmployeeIdSchema.parse(employeeId);
    const path = resolveWithinHome(dir!, `${id}.${FactoryAvatarTypeSchema.parse(type)}`);
    if (!path) throw new Error("Factory avatar path is outside the avatar directory");
    return path;
  }

  /** Remove temp files older than an hour; never follows symlinks. */
  async function sweep(): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(dir!);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const entry of entries.slice(0, SWEEP_MAX_ENTRIES)) {
      if (!entry.endsWith(".tmp")) continue;
      const path = join(dir!, entry);
      try {
        const info = await lstat(path);
        if (info.isFile() && !info.isSymbolicLink() && now() - info.mtimeMs > TEMP_MAX_AGE_MS) await rm(path, { force: true });
      } catch (error) {
        if (!isMissing(error)) log(`temp sweep failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      }
    }
  }

  async function removeOthers(employeeId: string, keep: FactoryAvatarType | null): Promise<void> {
    for (const type of FactoryAvatarTypeSchema.options) {
      if (type !== keep) await rm(pathFor(employeeId, type), { force: true });
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  function sweepInBackground(): void {
    void sweep().catch((error: unknown) => log(`temp sweep failed: ${error instanceof Error ? error.name : "UnknownError"}`));
  }

  return {
    start(startOptions = {}) {
      if (timer) return;
      sweepInBackground();
      timer = setInterval(sweepInBackground, startOptions.intervalMs ?? FACTORY_AVATAR_SWEEP_INTERVAL_MS);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    async write(employeeId, type, bytes) {
      if (bytes.byteLength === 0 || bytes.byteLength > FACTORY_AVATAR_MAX_BYTES) throw new Error("Factory avatar size out of range");
      const target = pathFor(employeeId, type);
      await mkdir(dir!, { recursive: true, mode: 0o700 });
      await sweep();
      const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        const handle = await open(temp, "wx", 0o600);
        try {
          await handle.writeFile(bytes);
        } finally {
          await handle.close();
        }
        await rename(temp, target);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
      await removeOthers(employeeId, type);
    },
    async read(employeeId, type) {
      try {
        const info = await lstat(pathFor(employeeId, type));
        if (!info.isFile() || info.size > FACTORY_AVATAR_MAX_BYTES) return null;
        return await readFile(pathFor(employeeId, type));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    remove: (employeeId) => removeOthers(employeeId, null),
  };
}
