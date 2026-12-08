import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BUILTIN_THEMES, THEME_ID_PATTERN, themeSourceOf, validateThemeContrast, type ThemeActive, type ThemeFile,
} from "@matrix-os/contracts/theme-file";
import { FONT_OPTIONS, MONO_FONT_OPTIONS } from "@matrix-os/brand/themes";
import { normalizeAppearance } from "@matrix-os/brand/themes/preferences";
import { appearanceFromWebTheme, deriveEffectiveThemeVariant } from "@matrix-os/brand/themes/web-theme";
import { readAppTheme, readThemeFile, summarizeThemeFile } from "./catalog.js";
import { appearanceFieldRevision, LegacyAppearancePatchSchema, updateAppearanceFieldRevisions } from "./legacy-appearance.js";
import { writeJsonAtomic } from "../agent-config/runtime-files.js";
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

/** Check the effective palette on every mode the owner can see. */
export function assertReadableAccent(accent: string, dataTheme: ThemeFile | null, mode: unknown, savedAppearance?: unknown): void {
  const bases: ("light" | "dark")[] = mode === "light" || mode === "dark" ? [mode] : ["light", "dark"];
  const appearance = { ...normalizeAppearance(savedAppearance), accent };
  for (const base of bases) {
    const palette = deriveEffectiveThemeVariant(appearance, base, dataTheme);
    const result = validateThemeContrast(palette);
    if (!result.ok) throw new ThemeAccentRejectedError(result.pair, result.ratio);
  }
}

const MAX_THEME_JSON_BYTES = 256 * 1024;
type ThemeJson = Record<string, unknown> & {
  appearance?: Record<string, unknown>;
  appearanceRevisions?: Record<string, number>;
  revision?: number;
  dataTheme?: ThemeFile | null;
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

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
  const previous = themeQueues.get(path);
  if (!previous && themeQueues.size >= MAX_THEME_QUEUES) return Promise.reject(new Error("Too many active theme files"));
  const result = (previous ?? Promise.resolve()).then(run);
  const tail = result.catch(onError).finally(() => {
    if (themeQueues.get(path) === tail) themeQueues.delete(path);
  });
  themeQueues.set(path, tail);
  return result;
}

async function resolveThemeData(homePath: string, id: string): Promise<ThemeFile | null> {
  const source = themeSourceOf(id);
  if (source === "builtin") {
    if (!isBuiltin(id)) throw new ThemeRejectedError();
    return null;
  }
  const read = source === "app" ? await readAppTheme(homePath, id) : await readThemeFile(homePath, id.slice(5));
  if (!read.ok || summarizeThemeFile(id.slice(5), read, id)?.status !== "ok") throw new ThemeRejectedError();
  return read.file;
}

function legacyAppearance(current: ThemeJson) {
  function strings(value: unknown): Record<string, string> {
    return Object.fromEntries(Object.entries(record(value)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  }
  const colors = strings(current.colors);
  const fonts = strings(current.fonts);
  const mode = current.mode === "light" || current.mode === "dark" ? current.mode : undefined;
  if (typeof current.name !== "string" && !Object.keys(colors).length && !Object.keys(fonts).length) {
    return normalizeAppearance({ mode });
  }
  return appearanceFromWebTheme({ name: typeof current.name === "string" ? current.name : "matrix", mode, colors, fonts });
}

function mergeUnversionedTheme(current: ThemeJson, body: Record<string, unknown>): ThemeJson {
  const { revision: _revision, appearanceRevisions: _fields, dataTheme: _data, notice: _notice, appearance, ...legacy } = body;
  const incoming = { ...record(appearance) };
  // A full document gives no evidence that a different selection is intentional.
  // Once a selection is managed by the theme store, keep it and accept older
  // clients' typography and other legacy settings.
  if (Object.hasOwn(current, "dataTheme") || current.appearance?.accent !== undefined) {
    const staleSelection = ["themeId", "accent", "customTheme"].some((key) =>
      Object.hasOwn(incoming, key) && JSON.stringify(incoming[key]) !== JSON.stringify(current.appearance?.[key]));
    if (staleSelection) {
      delete incoming.mode;
      delete legacy.mode;
    }
    delete incoming.themeId;
    delete incoming.accent;
    delete incoming.customTheme;
    if (appearance) {
      delete legacy.name;
      delete legacy.colors;
    }
  }
  return {
    ...current, ...legacy,
    ...(current.appearance || appearance ? { appearance: { ...current.appearance, ...incoming } } : {}),
  };
}

export class ThemeInvalidPatchError extends Error {}

/** Share the theme store's write queue and field revisions with the Web Appearance controls. */
export function writeLegacyTheme(homePath: string, body: Record<string, unknown>): Promise<ThemeJson> {
  const path = join(homePath, "system", "theme.json");
  return enqueueThemeWrite(path, async () => {
    const current = await readThemeJson(path);
    const revision = typeof current.revision === "number" ? current.revision : 0;
    const changedFonts: string[] = [];
    let next: ThemeJson;
    if (Object.hasOwn(body, "baseRevision")) {
      const parsed = LegacyAppearancePatchSchema.safeParse(body);
      if (!parsed.success) throw new ThemeInvalidPatchError();
      const { baseRevision, appearance: patch } = parsed.data;
      if (baseRevision > revision || Object.keys(patch).some((key) =>
        appearanceFieldRevision(current.appearanceRevisions, key, revision) > baseRevision)) {
        throw new ThemeConflictError(revision);
      }
      const { fontId, monoFontId, ...selection } = patch;
      const fonts = { ...record(current.fonts) };
      if (fontId !== undefined) {
        const name = FONT_OPTIONS.find((font) => font.id === fontId)!.family;
        if (fonts.sans !== name) changedFonts.push("fontId");
        fonts.sans = name;
      }
      if (monoFontId !== undefined) {
        const name = MONO_FONT_OPTIONS.find((font) => font.id === monoFontId)!.family;
        if (fonts.mono !== name) changedFonts.push("monoFontId");
        fonts.mono = name;
      }

      next = { ...current, ...(changedFonts.length > 0 ? { fonts } : {}) };
      const changesSelection = Object.keys(selection).length > 0;
      if (current.appearance || changesSelection) {
        const appearance = { ...(current.appearance ?? legacyAppearance(current)), ...patch };
        if (patch.accent === null) delete appearance.accent;
        else if (patch.accent !== undefined) appearance.accent = patch.accent.toLowerCase();
        if (patch.themeId !== undefined) next.dataTheme = await resolveThemeData(homePath, patch.themeId);
        else if (patch.accent !== undefined) next.dataTheme = current.dataTheme ?? null;
        if (changesSelection && typeof appearance.accent === "string") {
          assertReadableAccent(appearance.accent, next.dataTheme ?? null, appearance.mode, appearance);
        }
        next.appearance = appearance;
        if (patch.mode === "light" || patch.mode === "dark") next.mode = patch.mode;
      }
    } else {
      next = mergeUnversionedTheme(current, body);
      for (const [field, font] of [["fontId", "sans"], ["monoFontId", "mono"]] as const) {
        if (record(next.fonts)[font] !== record(current.fonts)[font]) changedFonts.push(field);
      }
    }
    next.appearanceRevisions = updateAppearanceFieldRevisions(current.appearanceRevisions, current.appearance, next.appearance, revision, changedFonts);
    next.revision = revision + 1;
    await writeJsonAtomic(path, next);
    return next;
  }, (error: unknown) => {
    if (!(error instanceof ThemeConflictError || error instanceof ThemeInvalidPatchError || error instanceof ThemeRejectedError || error instanceof ThemeAccentRejectedError)) {
      console.warn("[themes] legacy write failed", error instanceof Error ? error.name : "UnknownError");
    }
  });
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
      const dataTheme = patch.themeId !== undefined ? await resolveThemeData(homePath, patch.themeId)
        : patch.accent !== undefined ? json.dataTheme ?? null : undefined;
      const previousAppearance: Record<string, unknown> = json.appearance ?? { ...legacyAppearance(json) };
      const appearance = { ...previousAppearance };
      if (patch.themeId !== undefined) appearance.themeId = patch.themeId;
      if (patch.mode !== undefined) appearance.mode = patch.mode;
      if (patch.accent !== undefined) {
        if (patch.accent === null) delete appearance.accent;
        else appearance.accent = patch.accent.toLowerCase();
      }
      // Codex P1: the effective palette must stay readable with the accent, on every base the owner sees.
      const effectiveData = dataTheme !== undefined ? dataTheme : (json.dataTheme ?? null);
      if (typeof appearance.accent === "string" && (patch.accent !== undefined || patch.themeId !== undefined || patch.mode !== undefined)) {
        assertReadableAccent(appearance.accent, effectiveData, appearance.mode, appearance);
      }
      const next: ThemeJson = {
        ...json, appearance, revision: revision + 1, ...(dataTheme !== undefined ? { dataTheme } : {}),
        appearanceRevisions: updateAppearanceFieldRevisions(json.appearanceRevisions, previousAppearance, appearance, revision),
      };
      if (patch.mode === "light" || patch.mode === "dark") next.mode = patch.mode;
      await writeJsonAtomic(path, next);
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
      const appearance = { ...json.appearance, themeId: "matrix" };
      const next: ThemeJson = {
        ...json, appearance, dataTheme: null, revision: revision + 1,
        appearanceRevisions: updateAppearanceFieldRevisions(json.appearanceRevisions, json.appearance, appearance, revision),
        notice: { kind: "theme_missing", themeId, at: new Date().toISOString() },
      };
      await writeJsonAtomic(path, next);
      return true;
    }, (error: unknown) => console.warn("[themes] fallback failed", error instanceof Error ? error.name : "UnknownError"));
  }

  return { active, apply, fallBackIfMissing };
}
