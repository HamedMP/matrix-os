// User and imported terminal themes (spec 2772 B4, "Files"): data-only files in
// `~/system/terminal-themes/<id>.json` on the primary computer. At most 200
// files of 16 KB. Count-then-create runs under one mutex with an exclusive,
// atomic create (temp file, then link), so concurrent imports cannot pass 200
// and a crash never leaves a partial theme.
import { randomBytes } from "node:crypto";
import { link, lstat, mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { TerminalThemeSchema, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { resolveWithinHome } from "../path-security.js";
import { writeUtf8FileAtomic } from "../shell/atomic-write.js";

export const MAX_USER_THEMES = 200;
export const MAX_THEME_FILE_BYTES = 16 * 1024;
const STAGING_PREFIX = ".";
const STALE_STAGING_MS = 60_000;
const MAX_DIRECTORY_SCAN = 1_000;
const THEME_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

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

function slug(name: string): string {
  const value = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56);
  return THEME_ID.test(value) ? value : "theme";
}

export class TerminalThemeFiles {
  private readonly directory: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: { homePath: string; reservedIds: ReadonlySet<string> }) {
    const directory = resolveWithinHome(options.homePath, "system/terminal-themes");
    if (!directory) throw new Error("terminal theme directory outside home");
    this.directory = directory;
  }

  /** One writer at a time; no network or process call happens inside. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    // The caller receives the failure; the queue only orders the next writer.
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private path(id: string): string {
    if (!THEME_ID.test(id)) throw new ThemeNotFoundError();
    const path = resolveWithinHome(this.directory, `${id}.json`);
    if (!path) throw new ThemeNotFoundError();
    return path;
  }

  async list(): Promise<TerminalTheme[]> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const themes: TerminalTheme[] = [];
    for (const name of names.slice(0, MAX_DIRECTORY_SCAN)) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const id = name.slice(0, -5);
      if (!THEME_ID.test(id)) continue;
      const theme = await this.readTheme(join(this.directory, name), id);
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
    try {
      const info = await lstat(path);
      // Data only: regular files of bounded size; links and oversized files are ignored.
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_THEME_FILE_BYTES) return null;
      text = await readFile(path, "utf8");
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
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

  /** Creates one theme; returns it with its assigned id and, on a name clash, "(2)". */
  async create(input: TerminalThemeInput): Promise<TerminalTheme> {
    const theme = TerminalThemeInputSchema.parse(input);
    return this.exclusive(async () => {
      const existing = await this.list();
      if (existing.length >= MAX_USER_THEMES) throw new ThemeLimitError();
      const takenIds = new Set([...this.options.reservedIds, ...existing.map((entry) => entry.id)]);
      const takenNames = new Set(existing.map((entry) => entry.name.toLowerCase()));
      let name = theme.name;
      for (let n = 2; takenNames.has(name.toLowerCase()); n += 1) name = `${theme.name.slice(0, 56)} (${n})`;
      const base = slug(theme.name);
      let id = base;
      for (let n = 2; takenIds.has(id); n += 1) id = `${base}-${n}`;
      const created = TerminalThemeSchema.parse({ ...theme, name, id });
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const target = this.path(id);
      await this.sweepStaleStaging();
      const staging = join(this.directory, `${STAGING_PREFIX}${randomBytes(8).toString("hex")}.tmp`);
      try {
        const handle = await open(staging, "wx", 0o600);
        try {
          await handle.writeFile(`${JSON.stringify(created, null, 2)}\n`, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        // link() is exclusive (EEXIST) and atomic: the theme appears whole or not at all.
        await link(staging, target);
      } finally {
        // Every exit (write, sync, close or link failure) removes the staging file.
        await unlink(staging).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") console.warn("[terminal-themes] staging cleanup failed:", error.code);
        });
      }
      return created;
    });
  }

  /** Removes staging files a crash left behind (older than a minute). Regular files only; symlinks are skipped. */
  private async sweepStaleStaging(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const cutoff = Date.now() - STALE_STAGING_MS;
    for (const name of names.slice(0, MAX_DIRECTORY_SCAN)) {
      if (!name.startsWith(STAGING_PREFIX) || !name.endsWith(".tmp")) continue;
      const path = join(this.directory, name);
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs > cutoff) continue;
        await unlink(path);
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") console.warn("[terminal-themes] stale staging cleanup failed:", code ?? "unknown");
      }
    }
  }

  async update(id: string, input: TerminalThemeInput): Promise<TerminalTheme> {
    const theme = TerminalThemeInputSchema.parse(input);
    return this.exclusive(async () => {
      if (this.options.reservedIds.has(id)) throw new ThemeNotFoundError();
      const path = this.path(id);
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink()) throw new ThemeNotFoundError();
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ThemeNotFoundError();
        throw error;
      }
      const updated = TerminalThemeSchema.parse({ ...theme, id });
      await writeUtf8FileAtomic(path, `${JSON.stringify(updated, null, 2)}\n`);
      return updated;
    });
  }

  remove(id: string): Promise<void> {
    return this.exclusive(async () => {
      if (this.options.reservedIds.has(id)) throw new ThemeNotFoundError();
      try {
        await unlink(this.path(id));
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ThemeNotFoundError();
        throw error;
      }
    });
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
