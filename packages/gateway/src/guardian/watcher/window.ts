import { chmod, readFile, rename, writeFile } from "node:fs/promises";

/**
 * The onboarding window decides how long the watcher runs. `window.json`
 * (`{ endsAt }`) is the only file the watcher writes under MATRIX_HOME; the
 * sync agent reads it to disable the unit once the window is over.
 */

/** Longest a watcher runs without the platform confirming its window. */
export const WINDOW_CAP_MS = 15 * 86_400_000;

export async function writeWindowFile(path: string, endsAt: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ endsAt })}\n`, { mode: 0o640 });
  // A stale temp file from a crash keeps its old mode, so set it explicitly.
  await chmod(tmp, 0o640);
  await rename(tmp, path);
}

/** Window end in epoch ms, or null when the file is missing or unreadable as a window. */
export async function readWindowFile(path: string): Promise<number | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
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
