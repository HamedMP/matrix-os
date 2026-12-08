import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  BUILTIN_THEMES, THEME_ID_PATTERN, deriveThemeFilePalette, themeSourceOf, validateThemeContrast, type ThemeActive, type ThemeFile,
} from "@matrix-os/contracts/theme-file";
import { readAppTheme, readThemeFile, summarizeThemeFile } from "./catalog.js";
import { capturePublicApiEvent } from "../public-api/analytics.js";

export class ThemeConflictError extends Error {
  constructor(readonly latestRevision: number) {
    super("Theme changed elsewhere");
    this.name = "ThemeConflictError";
  }
}
export class ThemeRejectedError extends Error {
  constructor() {
    super("Theme is not available");
    this.name = "ThemeRejectedError";
  }
}

/** An accent whose effective palette fails the 4.5:1 text contrast on a base the owner can see. */
export class ThemeAccentRejectedError extends Error {
  constructor(readonly pair: string, readonly ratio: number) {
    super("Accent is not readable");
    this.name = "ThemeAccentRejectedError";
  }
}

/**
 * Checks the palette the renderers derive from this accent (the same derivation, deriveThemeFilePalette)
 * on the data theme's base, or on the fixed mode's base, or on both for "system".
 */
export function assertReadableAccent(accent: string, dataTheme: ThemeFile | null, mode: unknown): void {
  const bases: ("light" | "dark")[] = dataTheme ? [dataTheme.base] : mode === "light" || mode === "dark" ? [mode] : ["light", "dark"];
  for (const base of bases) {
    const palette = deriveThemeFilePalette({ base, accent, ...(dataTheme?.canvas ? { canvas: dataTheme.canvas } : {}),
      ...(dataTheme?.tokens ? { tokens: dataTheme.tokens } : {}), ...(dataTheme?.terminal ? { terminal: dataTheme.terminal } : {}) });
    const result = validateThemeContrast(palette);
    if (!result.ok) throw new ThemeAccentRejectedError(result.pair, result.ratio);
  }
}

const MAX_THEME_JSON_BYTES = 256 * 1024;
type ThemeJson = Record<string, unknown> & { appearance?: Record<string, unknown>; revision?: number; dataTheme?: ThemeFile | null };

async function readThemeJson(path: string): Promise<ThemeJson> {
  try {
    const text = await readFile(path, "utf8");
    if (text.length > MAX_THEME_JSON_BYTES) return {};
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as ThemeJson : {};
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return {};
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
}

const isBuiltin = (id: string) => BUILTIN_THEMES.some((theme) => theme.id === id) || id === "custom";
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Single writer of `system/theme.json` appearance (spec 2773 T4): changes are
 * serialized in process, checked against the top-level `revision`, and written
 * atomically (temp file + rename). Every other field of the file is kept.
 */
/**
 * One write queue per theme.json, shared by every store and by the legacy
 * Appearance writer (Codex P1: the legacy PUT replaced the file outside the
 * queue and reset its revision). The tail never rejects; callers see their own result.
 */
const MAX_THEME_QUEUES = 64;
const themeQueues = new Map<string, Promise<unknown>>();
function enqueueThemeWrite<T>(path: string, run: () => Promise<T>, onError: (error: unknown) => void): Promise<T> {
  if (!themeQueues.has(path) && themeQueues.size >= MAX_THEME_QUEUES) {
    const oldest = themeQueues.keys().next().value;
    if (oldest !== undefined) themeQueues.delete(oldest);
  }
  const result = (themeQueues.get(path) ?? Promise.resolve()).then(run);
  themeQueues.set(path, result.catch(onError));
  return result;
}

/**
 * The legacy Appearance writer (PUT /api/theme): merges its fields into
 * theme.json instead of replacing it, keeps the fields only the theme store
 * writes (dataTheme, notice, accent), and bumps the revision so a stale
 * themes.apply is refused.
 */
export function writeLegacyTheme(homePath: string, body: Record<string, unknown>): Promise<void> {
  const path = join(homePath, "system", "theme.json");
  return enqueueThemeWrite(path, async () => {
    const current = await readThemeJson(path);
    const revision = typeof current.revision === "number" ? current.revision : 0;
    const { revision: _ignored, dataTheme: _data, notice: _notice, ...legacy } = body;
    const appearance = typeof legacy.appearance === "object" && legacy.appearance !== null
      ? { ...(current.appearance ?? {}), ...(legacy.appearance as Record<string, unknown>) } : current.appearance;
    const next: ThemeJson = { ...current, ...legacy, ...(appearance ? { appearance } : {}), revision: revision + 1 };
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
    await rename(temp, path);
  }, (error: unknown) => console.warn("[themes] legacy write failed", error instanceof Error ? error.name : "UnknownError"));
}

export function createThemeStore(homePath: string) {
  const path = join(homePath, "system", "theme.json");

  async function active(): Promise<ThemeActive & { dataTheme: ThemeFile | null }> {
    const json = await readThemeJson(path);
    const appearance = json.appearance ?? {};
    const requested = typeof appearance.themeId === "string" ? appearance.themeId : "matrix";
    let themeId = requested;
    let fellBack = false;
    let dataTheme: ThemeFile | null = null;
    if (themeSourceOf(requested) === "file") {
      const read = await readThemeFile(homePath, requested.slice(5));
      if (read.ok) dataTheme = read.file;
      else { themeId = "matrix"; fellBack = true; }
    } else if (themeSourceOf(requested) === "app") {
      const read = await readAppTheme(homePath, requested);
      if (read.ok) dataTheme = read.file;
      else { themeId = "matrix"; fellBack = true; }
    } else if (!isBuiltin(requested)) {
      // An unknown id shows Matrix, never silently.
      themeId = "matrix";
      fellBack = requested !== "matrix";
    }
    const mode = appearance.mode === "dark" || appearance.mode === "system" ? appearance.mode : "light";
    const accent = typeof appearance.accent === "string" && HEX.test(appearance.accent) ? appearance.accent.toLowerCase() : null;
    const revision = typeof json.revision === "number" && Number.isSafeInteger(json.revision) && json.revision >= 0 ? json.revision : 0;
    const raw = json.notice as { kind?: unknown; themeId?: unknown; at?: unknown } | undefined;
    const notice = raw && raw.kind === "theme_missing" && typeof raw.themeId === "string" && THEME_ID_PATTERN.test(raw.themeId)
      && raw.themeId.length <= 120 && typeof raw.at === "string" && raw.at.length <= 40 && Number.isFinite(Date.parse(raw.at))
      ? { kind: "theme_missing" as const, themeId: raw.themeId, at: raw.at } : null;
    return { themeId, mode, accent, revision, fellBack, dataTheme, ...(notice ? { notice } : {}) };
  }

  async function apply(patch: { baseRevision: number; themeId?: string; mode?: "light" | "dark" | "system"; accent?: string | null }) {
    const run = enqueueThemeWrite(path, async () => {
      const json = await readThemeJson(path);
      const revision = typeof json.revision === "number" ? json.revision : 0;
      if (patch.baseRevision !== revision) throw new ThemeConflictError(revision);
      let dataTheme: ThemeFile | null | undefined;
      if (patch.themeId !== undefined) {
        if (themeSourceOf(patch.themeId) === "file" || themeSourceOf(patch.themeId) === "app") {
          const app = themeSourceOf(patch.themeId) === "app";
          const read = app ? await readAppTheme(homePath, patch.themeId) : await readThemeFile(homePath, patch.themeId.slice(5));
          if (!read.ok) throw new ThemeRejectedError();
          if (summarizeThemeFile(patch.themeId.slice(5), read, patch.themeId)?.status !== "ok") throw new ThemeRejectedError();
          dataTheme = read.file;
        } else if (!isBuiltin(patch.themeId)) {
          throw new ThemeRejectedError();
        } else {
          dataTheme = null;
        }
      }
      const appearance = { ...(json.appearance ?? {}) };
      if (patch.themeId !== undefined) appearance.themeId = patch.themeId;
      if (patch.mode !== undefined) appearance.mode = patch.mode;
      if (patch.accent !== undefined) {
        if (patch.accent === null) delete appearance.accent;
        else appearance.accent = patch.accent.toLowerCase();
      }
      // Codex P1: the effective palette must stay readable with the accent, on every base the owner sees.
      const effectiveData = dataTheme !== undefined ? dataTheme : (json.dataTheme ?? null);
      if (typeof appearance.accent === "string" && (patch.accent !== undefined || patch.themeId !== undefined || patch.mode !== undefined)) {
        assertReadableAccent(appearance.accent, effectiveData, appearance.mode);
      }
      const next: ThemeJson = { ...json, appearance, revision: revision + 1, ...(dataTheme !== undefined ? { dataTheme } : {}) };
      if (patch.mode === "light" || patch.mode === "dark") next.mode = patch.mode;
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.${randomUUID()}.tmp`;
      await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
      await rename(temp, path);
    }, (error: unknown) => {
      // The queue only orders writes; each caller sees its own failure through `run`.
      if (!(error instanceof ThemeConflictError || error instanceof ThemeRejectedError || error instanceof ThemeAccentRejectedError)) {
        console.warn("[themes] apply failed", error instanceof Error ? error.name : "UnknownError");
      }
    });
    const source = patch.themeId === undefined ? null : themeSourceOf(patch.themeId) === "app" ? "app" as const : themeSourceOf(patch.themeId) === "file" ? "file" as const : "builtin" as const;
    if (source) {
      run.then(
        () => capturePublicApiEvent({ event: "theme_applied", properties: { source } }),
        (error: unknown) => { if (error instanceof ThemeRejectedError) capturePublicApiEvent({ event: "theme_rejected", properties: { source } }); },
      );
    }
    await run;
    return active();
  }

  /**
   * Spec 2773 E7: when the applied file or app theme is gone, show Matrix
   * instead of a copy of the deleted theme, and leave a one-time notice the
   * shells turn into a toast. Queued with apply; returns whether it fell back.
   */
  async function fallBackIfMissing(): Promise<boolean> {
    return enqueueThemeWrite(path, async () => {
      const json = await readThemeJson(path);
      const themeId = typeof json.appearance?.themeId === "string" ? json.appearance.themeId : null;
      const source = themeId ? themeSourceOf(themeId) : null;
      if (!themeId || (source !== "file" && source !== "app")) return false;
      const read = source === "app" ? await readAppTheme(homePath, themeId) : await readThemeFile(homePath, themeId.slice(5));
      if (read.ok || read.reason !== "missing") return false;
      const revision = typeof json.revision === "number" ? json.revision : 0;
      const next: ThemeJson = {
        ...json, appearance: { ...json.appearance, themeId: "matrix" }, dataTheme: null, revision: revision + 1,
        notice: { kind: "theme_missing", themeId, at: new Date().toISOString() },
      };
      const temp = `${path}.${randomUUID()}.tmp`;
      await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
      await rename(temp, path);
      return true;
    }, (error: unknown) => console.warn("[themes] fallback failed", error instanceof Error ? error.name : "UnknownError"));
  }

  return { active, apply, fallBackIfMissing };
}
