// User and imported terminal themes (spec 2772 B4, "Files"): data-only files in
// `~/system/terminal-themes/<id>.json` on the primary computer. At most 200
// files of 16 KB. Count-then-create runs under one mutex with an exclusive,
// atomic create (temp file, then link), so concurrent imports cannot pass 200
// and a crash never leaves a partial theme.
//
// Every operation first checks that `system` and `system/terminal-themes` are
// real directories (never symlinks) below the real home, then works through an
// open handle on that directory, so a redirected ancestor cannot move a read,
// write, delete or cleanup outside the home.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { TerminalThemeSchema, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";

export const MAX_USER_THEMES = 200;
export const MAX_THEME_FILE_BYTES = 16 * 1024;
const THEME_DIRECTORY = ["system", "terminal-themes"] as const;
const STAGING_PREFIX = ".";
const STALE_STAGING_MS = 60_000;
const MAX_DIRECTORY_SCAN = 1_000;
const THEME_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Absent flags (non-POSIX platforms) are 0, so the open still works without them.
const OPEN_DIRECTORY = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const OPEN_THEME = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** What a client sends to create or import a theme; the server assigns the id. */
export const TerminalThemeInputSchema = TerminalThemeSchema.omit({ id: true, source: true }).extend({
  source: z.enum(["user", "imported"]),
}).strict();
export type TerminalThemeInput = z.infer<typeof TerminalThemeInputSchema>;

export class ThemeLimitError extends Error {
  constructor() { super("terminal theme limit reached"); this.name = "ThemeLimitError"; }
}
export class ThemeNotFoundError extends Error {
  constructor() { super("terminal theme not found"); this.name = "ThemeNotFoundError"; }
}
/** The theme directory, or one of its parents, is a symlink or not a directory. Carries no path. */
export class ThemeStoreUnsafeError extends Error {
  constructor() { super("terminal theme directory is not a real directory inside the home"); this.name = "ThemeStoreUnsafeError"; }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String((error as NodeJS.ErrnoException).code) : undefined;
}

function slug(name: string): string {
  const value = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56);
  return THEME_ID.test(value) ? value : "theme";
}

export class TerminalThemeFiles {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: { homePath: string; reservedIds: ReadonlySet<string> }) {}

  /** One writer at a time; no network or process call happens inside. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    // The caller receives the failure; the queue only orders the next writer.
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Runs `work` with a path to the verified theme directory. Returns null when the
   * directory does not exist and `create` is false. Throws ThemeStoreUnsafeError when
   * `system` or `system/terminal-themes` is a symlink or not a directory.
   *
   * The home path itself may be a symlink (it is operator configuration); everything
   * below its real location must be a real directory.
   */
  private async withDirectory<T>(create: boolean, work: (directory: string) => Promise<T>): Promise<T | null> {
    let current: string;
    try {
      current = await realpath(this.options.homePath);
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT" && !create) return null;
      throw error;
    }
    for (const segment of THEME_DIRECTORY) {
      current = join(current, segment);
      let info = await lstat(current).catch((error: unknown) => {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      });
      if (!info) {
        if (!create) return null;
        // Not recursive: each new directory is made inside a parent that was just verified.
        await mkdir(current, { mode: 0o700 }).catch((error: unknown) => {
          if (errorCode(error) !== "EEXIST") throw error;
        });
        info = await lstat(current);
      }
      if (info.isSymbolicLink() || !info.isDirectory()) throw new ThemeStoreUnsafeError();
    }
    let handle;
    try {
      handle = await open(current, OPEN_DIRECTORY);
    } catch (error: unknown) {
      const code = errorCode(error);
      // The last entry became a symlink or a file after the check above.
      if (code === "ELOOP" || code === "ENOTDIR") throw new ThemeStoreUnsafeError();
      throw error;
    }
    try {
      // The open handle must be the directory that was verified, still at its real place in the home.
      const [held, entry, real] = await Promise.all([handle.stat(), lstat(current), realpath(current)]);
      if (real !== current || !held.isDirectory() || entry.dev !== held.dev || entry.ino !== held.ino) {
        throw new ThemeStoreUnsafeError();
      }
      return await work(await this.anchor(handle.fd, current));
    } finally {
      await handle.close();
    }
  }

  /**
   * On Linux, a path through the open handle: it names the verified directory itself,
   * so swapping a parent for a symlink afterwards cannot redirect it. Elsewhere, or
   * without /proc, the verified path.
   */
  private async anchor(fd: number, verified: string): Promise<string> {
    if (process.platform !== "linux") return verified;
    const anchored = `/proc/self/fd/${fd}`;
    try {
      return (await realpath(anchored)) === verified ? anchored : verified;
    } catch (error: unknown) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "EACCES" || code === "ENOTDIR") return verified;
      throw error;
    }
  }

  private file(directory: string, id: string): string {
    if (!THEME_ID.test(id)) throw new ThemeNotFoundError();
    return join(directory, `${id}.json`);
  }

  async list(): Promise<TerminalTheme[]> {
    return (await this.withDirectory(false, (directory) => this.listIn(directory))) ?? [];
  }

  private async listIn(directory: string, entries?: readonly string[]): Promise<TerminalTheme[]> {
    const themes: TerminalTheme[] = [];
    for (const name of (entries ?? await readdir(directory)).slice(0, MAX_DIRECTORY_SCAN)) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const id = name.slice(0, -5);
      if (!THEME_ID.test(id)) continue;
      const theme = await this.readTheme(join(directory, name), id);
      if (theme) themes.push(theme);
    }
    return themes.sort((left, right) => left.name.localeCompare(right.name));
  }

  /**
   * One listed file, or null when it is not a usable theme. A file the owner left
   * half-edited or removed during the scan is skipped, so it never blocks the others.
   */
  private async readTheme(path: string, id: string): Promise<TerminalTheme | null> {
    let text: string;
    let handle;
    try {
      // O_NOFOLLOW: a symlinked theme file is refused by the open itself.
      handle = await open(path, OPEN_THEME);
    } catch (error: unknown) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ELOOP") return null;
      throw error;
    }
    try {
      // Checked on the open handle, so the file that is read is the file that was checked.
      const info = await handle.stat();
      // Data only: regular files of bounded size; everything else is ignored.
      if (!info.isFile() || info.size > MAX_THEME_FILE_BYTES) return null;
      const buffer = Buffer.alloc(MAX_THEME_FILE_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, MAX_THEME_FILE_BYTES, 0);
      text = buffer.toString("utf8", 0, bytesRead);
    } finally {
      await handle.close();
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      console.warn("[terminal-themes] skipped a theme file that is not valid JSON");
      return null;
    }
    const parsed = TerminalThemeSchema.safeParse(value);
    return parsed.success && parsed.data.id === id && parsed.data.source !== "builtin" ? parsed.data : null;
  }

  /**
   * Writes one theme to a new staging file in the verified directory, hands it to
   * `commit`, and removes the staging name on every exit (write, sync, close or commit failure).
   */
  private async staged(directory: string, theme: TerminalTheme, commit: (staging: string) => Promise<void>): Promise<void> {
    const staging = join(directory, `${STAGING_PREFIX}${randomBytes(8).toString("hex")}.tmp`);
    try {
      // "wx" is exclusive and never follows a symlink at the staging name.
      const handle = await open(staging, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(theme, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await commit(staging);
    } finally {
      await unlink(staging).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") console.warn("[terminal-themes] staging cleanup failed:", errorCode(error) ?? "unknown");
      });
    }
  }

  /** Throws ThemeNotFoundError unless the entry is a regular file (a symlink is not). */
  private async requireThemeFile(path: string): Promise<void> {
    let info;
    try {
      info = await lstat(path);
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") throw new ThemeNotFoundError();
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink()) throw new ThemeNotFoundError();
  }

  /** Creates one theme; returns it with its assigned id and, on a name clash, "(2)". */
  async create(input: TerminalThemeInput): Promise<TerminalTheme> {
    const theme = TerminalThemeInputSchema.parse(input);
    const created = await this.exclusive(() => this.withDirectory(true, async (directory) => {
      const entries = await readdir(directory);
      const existing = await this.listIn(directory, entries);
      if (existing.length >= MAX_USER_THEMES) throw new ThemeLimitError();
      // Every `<id>.json` entry holds its id, usable or not (bad JSON, another id,
      // a symlink, past the scan cap): link() would otherwise fail with EEXIST.
      // Names only; nothing beyond the scan cap is opened.
      const takenIds = new Set([
        ...this.options.reservedIds,
        ...existing.map((entry) => entry.id),
        ...entries.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)),
      ]);
      const takenNames = new Set(existing.map((entry) => entry.name.toLowerCase()));
      let name = theme.name;
      for (let n = 2; takenNames.has(name.toLowerCase()); n += 1) name = `${theme.name.slice(0, 56)} (${n})`;
      const base = slug(theme.name);
      let id = base;
      for (let n = 2; takenIds.has(id); n += 1) id = `${base}-${n}`;
      const next = TerminalThemeSchema.parse({ ...theme, name, id });
      const target = this.file(directory, id);
      await this.sweepStaleStaging(directory);
      // link() is exclusive (EEXIST) and atomic: the theme appears whole or not at all.
      await this.staged(directory, next, (staging) => link(staging, target));
      return next;
    }));
    // With create: true the directory always exists, so null cannot happen; fail closed if it does.
    if (!created) throw new ThemeStoreUnsafeError();
    return created;
  }

  /** Removes staging files a crash left behind (older than a minute). Regular files only; symlinks are skipped. */
  private async sweepStaleStaging(directory: string): Promise<void> {
    const cutoff = Date.now() - STALE_STAGING_MS;
    for (const name of (await readdir(directory)).slice(0, MAX_DIRECTORY_SCAN)) {
      if (!name.startsWith(STAGING_PREFIX) || !name.endsWith(".tmp")) continue;
      const path = join(directory, name);
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs > cutoff) continue;
        await unlink(path);
      } catch (error: unknown) {
        const code = errorCode(error);
        if (code !== "ENOENT") console.warn("[terminal-themes] stale staging cleanup failed:", code ?? "unknown");
      }
    }
  }

  async update(id: string, input: TerminalThemeInput): Promise<TerminalTheme> {
    const theme = TerminalThemeInputSchema.parse(input);
    const updated = await this.exclusive(async () => {
      if (this.options.reservedIds.has(id)) throw new ThemeNotFoundError();
      return this.withDirectory(false, async (directory) => {
        const path = this.file(directory, id);
        await this.requireThemeFile(path);
        const next = TerminalThemeSchema.parse({ ...theme, id });
        // rename() replaces the entry itself and never writes through a symlink put there meanwhile.
        await this.staged(directory, next, (staging) => rename(staging, path));
        return next;
      });
    });
    if (!updated) throw new ThemeNotFoundError();
    return updated;
  }

  async remove(id: string): Promise<void> {
    const removed = await this.exclusive(async () => {
      if (this.options.reservedIds.has(id)) throw new ThemeNotFoundError();
      return this.withDirectory(false, async (directory) => {
        const path = this.file(directory, id);
        await this.requireThemeFile(path);
        try {
          // unlink() removes the entry itself, never a symlink's target.
          await unlink(path);
        } catch (error: unknown) {
          if (errorCode(error) === "ENOENT") throw new ThemeNotFoundError();
          throw error;
        }
        return true;
      });
    });
    if (!removed) throw new ThemeNotFoundError();
  }

  /** Each theme commits on its own; a full store stops the rest, earlier ones stay. */
  async importBatch(themes: readonly TerminalThemeInput[]): Promise<{
    imported: TerminalTheme[];
    skipped: Array<{ name: string; reason: "theme_limit_reached" | "invalid" }>;
  }> {
    const imported: TerminalTheme[] = [];
    const skipped: Array<{ name: string; reason: "theme_limit_reached" | "invalid" }> = [];
    let full = false;
    for (const theme of themes) {
      if (full) { skipped.push({ name: theme.name, reason: "theme_limit_reached" }); continue; }
      try {
        imported.push(await this.create(theme));
      } catch (error: unknown) {
        if (error instanceof ThemeLimitError) { full = true; skipped.push({ name: theme.name, reason: "theme_limit_reached" }); continue; }
        if (error instanceof z.ZodError) { skipped.push({ name: theme.name, reason: "invalid" }); continue; }
        throw error;
      }
    }
    return { imported, skipped };
  }
}
