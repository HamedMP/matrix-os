import { randomBytes } from "node:crypto";
import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

// `<name>.matrixos-<uuid>.tmp` and `<name>.<pid>.<n>.tmp` are older names;
// `.mx-<16 hex>.tmp` is the short staging name new writes use.
const MATRIXOS_TEMP_FILE_SUFFIX = /\.(?:\d+\.\d+|matrixos-[0-9a-f-]{36})\.tmp$/i;
const MATRIXOS_STAGING_FILE_NAME = /^\.mx-[0-9a-f]{16}\.tmp$|\.matrixos-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;
/**
 * A fresh staging file path in `dir`. The name does not depend on the file
 * being replaced, so a long but valid filename still fits once staged.
 */
export function stagingPathIn(dir: string): string {
  return join(dir, `.mx-${randomBytes(8).toString("hex")}.tmp`);
}

/**
 * Whether `name` is a staging file this client writes and then renames: the
 * sync watcher and scans never upload one. Unlike the cleanup check, this
 * leaves out the old `<name>.<n>.<n>.tmp` form, which an owner's file can match.
 */
export function isMatrixosStagingFileName(name: string): boolean {
  return MATRIXOS_STAGING_FILE_NAME.test(name);
}

/** Whether `name` is a temporary file this client creates. */
export function isMatrixosTempFileName(name: string): boolean {
  return MATRIXOS_STAGING_FILE_NAME.test(name) || MATRIXOS_TEMP_FILE_SUFFIX.test(name);
}

const TEMP_CLEANUP_MAX_DEPTH = 64;
const TEMP_CLEANUP_MAX_ENTRIES = 10_000;

interface TempCleanupLogger {
  warn: (msg: string, err?: unknown) => void;
}

export async function cleanupStaleMatrixosTempFiles(
  rootDir: string,
  options?: {
    olderThanMs?: number;
    logger?: TempCleanupLogger;
  },
): Promise<void> {
  const cutoff = Date.now() - (options?.olderThanMs ?? 60_000);
  const logger = options?.logger;
  let visited = 0;
  let capped = false;

  const walk = async (dir: string, depth = 0): Promise<void> => {
    if (capped || depth > TEMP_CLEANUP_MAX_DEPTH) {
      return;
    }

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        "code" in err &&
        (err as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        return;
      }
      throw err;
    }

    for (const entry of entries) {
      visited++;
      if (visited > TEMP_CLEANUP_MAX_ENTRIES) {
        capped = true;
        logger?.warn(
          `Temp file cleanup stopped after scanning ${TEMP_CLEANUP_MAX_ENTRIES.toLocaleString()} entries under ${rootDir}`,
        );
        return;
      }

      const absPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, depth + 1);
        if (capped) return;
        continue;
      }
      if (!entry.isFile() || !isMatrixosTempFileName(entry.name)) {
        continue;
      }

      let stats;
      try {
        stats = await lstat(absPath);
      } catch (err: unknown) {
        if (
          err instanceof Error &&
          "code" in err &&
          (err as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          continue;
        }
        throw err;
      }
      if (!stats.isFile() || stats.mtimeMs > cutoff) {
        continue;
      }
      try {
        await unlink(absPath);
      } catch (err: unknown) {
        if (
          err instanceof Error &&
          "code" in err &&
          (err as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          continue;
        }
        logger?.warn(`Failed to delete stale temp file ${absPath}`, err);
      }
    }
  };

  await walk(rootDir);
}
