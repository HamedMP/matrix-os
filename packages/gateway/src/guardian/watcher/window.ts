import { constants } from "node:fs";
import { lstat, open, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * The onboarding window decides how long the watcher runs. `window.json`
 * (`{ endsAt }`) is the only file the watcher writes under MATRIX_HOME; the
 * sync agent reads it to disable the unit once the window is over.
 */

/** Longest a watcher runs without the platform confirming its window. */
export const WINDOW_CAP_MS = 15 * 86_400_000;

/** A valid window.json is ~40 bytes; anything past this is not read. */
export const WINDOW_FILE_MAX_BYTES = 4_096;

const TEMP_FILE = /^window\.json\.\d{1,10}(?:\.\d{1,10})?\.tmp$/;

// Window writes in this process run one at a time, in call order, so the last
// requested window is the one left on disk; each also gets its own temp name.
let writeChain: Promise<void> = Promise.resolve();
let tempCounter = 0;

export class GuardianPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardianPathError";
  }
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** The guardian directory must be a real directory, never a symlink to somewhere else. */
async function assertRealDirectory(dir: string): Promise<void> {
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new GuardianPathError("guardian directory is not a plain directory");
}

/** Removes `window.json.<pid>.tmp` leftovers from crashed writes. Unlinking a symlink removes only the link. */
export async function cleanStaleWindowTemps(dir: string): Promise<void> {
  await assertRealDirectory(dir);
  for (const name of await readdir(dir)) {
    if (!TEMP_FILE.test(name)) continue;
    try {
      await unlink(join(dir, name));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}

/** Atomically replaces window.json. Concurrent calls are serialized; the last call's value wins. */
export function writeWindowFile(path: string, endsAt: string): Promise<void> {
  const run = writeChain.then(() => writeWindowFileNow(path, endsAt));
  // The chain only orders writes; each caller still sees its own failure through `run`.
  writeChain = run.catch((err: unknown) => {
    if (!(err instanceof Error)) console.warn("[guardian] window write rejected with a non-error value");
  });
  return run;
}

async function writeWindowFileNow(path: string, endsAt: string): Promise<void> {
  await assertRealDirectory(dirname(path));
  const existing = await lstatOrNull(path);
  if (existing && !existing.isFile()) throw new GuardianPathError("window.json is not a regular file");
  tempCounter = (tempCounter + 1) % 1_000_000_000;
  const tmp = join(dirname(path), `${basename(path)}.${process.pid}.${tempCounter}.tmp`);
  let created = false;
  try {
    // "wx" never follows or reuses an existing path, so the temp file is always new.
    const handle = await open(tmp, "wx", 0o640);
    created = true;
    try {
      await handle.writeFile(`${JSON.stringify({ endsAt })}\n`);
      await handle.chmod(0o640);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // rename replaces the directory entry itself; it never writes through a link.
    await rename(tmp, path);
  } catch (err: unknown) {
    // Cleanup policy: a failed write deletes only the temp file it created; startup sweeps crashed writes.
    if (created) {
      await unlink(tmp).catch((cleanupErr: unknown) => {
        if ((cleanupErr as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupErr;
      });
    }
    throw err;
  }
}

/** Window end in epoch ms, or null when the file is missing, a symlink, or unreadable as a window. */
export async function readWindowFile(path: string): Promise<number | null> {
  const info = await lstatOrNull(path);
  if (!info || !info.isFile() || info.size > WINDOW_FILE_MAX_BYTES) return null;
  let text: string;
  try {
    // O_NOFOLLOW: a symlink swapped in after the lstat is refused, not followed.
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      // One byte past the cap tells a file that grew after the lstat from one that fits.
      const buffer = Buffer.alloc(WINDOW_FILE_MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > WINDOW_FILE_MAX_BYTES) return null;
      text = buffer.toString("utf8", 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP") return null;
    throw err;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const endsAt = value && typeof value === "object" ? (value as { endsAt?: unknown }).endsAt : undefined;
  const ms = typeof endsAt === "string" ? Date.parse(endsAt) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

export interface WindowControllerOptions {
  now: () => number;
  firstStartedAt: number;
  persist: (endsAt: string) => Promise<void>;
  exit: (code: number) => void;
  log: (message: string) => void;
}

export function createWindowController(options: WindowControllerOptions) {
  let deadline: number | null = null;
  let persisted: string | null = null;

  async function save(endsAt: string): Promise<void> {
    if (persisted === endsAt) return;
    try {
      await options.persist(endsAt);
      persisted = endsAt;
    } catch (err: unknown) {
      options.log(`window file not written: ${(err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.name : "UnknownError")}`);
    }
  }

  function check(at = options.now()): boolean {
    if (deadline === null || at < deadline) return false;
    options.exit(0);
    return true;
  }

  return {
    /** Platform answer: null means the owner has no window, which ends now. */
    async update(windowEndsAt: string | null): Promise<void> {
      const parsed = windowEndsAt === null ? Number.NaN : Date.parse(windowEndsAt);
      const end = Number.isFinite(parsed) ? parsed : options.now();
      deadline = end;
      await save(new Date(end).toISOString());
      check();
    },
    /** Platform unreachable: keep the last known window, never past the cap from first start. */
    async provisional(knownEndsAt: number | null): Promise<void> {
      const cap = options.firstStartedAt + WINDOW_CAP_MS;
      if (knownEndsAt !== null) {
        deadline = Math.min(knownEndsAt, cap);
        return;
      }
      deadline = cap;
      await save(new Date(cap).toISOString());
    },
    check,
  };
}
