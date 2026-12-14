import { PreviewPairProfileBindingSchema } from "@matrix-os/contracts/preview-pair-launch";
import { ShortcutOverridesSchema } from "@matrix-os/contracts/keyboard-shortcuts";
// Local UI state (FR-084): only recreatable data lives here — profile pointer,
// window bounds, panel layouts, appearance. Atomic writes (tmp + rename),
// schema-validated keys, bounded panel-layout retention.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { FirstRunStateV1Schema, StudioShellPrefsV1Schema } from "@matrix-os/contracts/studio";
import { FONT_OPTIONS, MONO_FONT_OPTIONS } from "@matrix-os/brand/themes";
import { ProjectViewsStateSchema } from "../../shared/project-views";
import {
  DesktopReleaseNotesSchema,
  DesktopUpdateVersionSchema,
} from "../../shared/desktop-update";
import { ProviderPreferencesSchema } from "../../shared/provider-preferences";
import { FirstTerminalImportedThemesSchema, FirstTerminalLookSchema } from "../../shared/terminal-first-run-look";
import { InstalledAppsReopenSchema } from "../installed-apps/reopen";

export const PANEL_LAYOUT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

// New fields remain optional so older state files keep validating.
const CustomColorsSchema = z.strictObject({
  background: z.string().regex(/^#[\da-f]{6}$/i).optional(),
  surface: z.string().regex(/^#[\da-f]{6}$/i).optional(),
  text: z.string().regex(/^#[\da-f]{6}$/i).optional(),
  accent: z.string().regex(/^#[\da-f]{6}$/i).optional(),
  border: z.string().regex(/^#[\da-f]{6}$/i).optional(),
});
const AppearanceSchema = z
  .object({
    theme: z.enum(["dark", "light", "system"]),
    themeId: z.string().min(1).max(64).optional(),
    fontId: z.enum(FONT_OPTIONS.map(font => font.id)).optional(),
    monoFontId: z.enum(MONO_FONT_OPTIONS.map(font => font.id)).optional(),
    customTheme: z.strictObject({
      baseThemeId: z.string().regex(/^[a-z-]{1,32}$/),
      light: CustomColorsSchema,
      dark: CustomColorsSchema,
    }).nullable().optional(),
    zoom: z.number().min(0.5).max(2).optional(),
  })
  .strict();

const TerminalAppearanceSchema = z.union([
  z.strictObject({ appThemeId: z.enum(["light", "matrix-dark", "matrix"]) }),
  // Read-compatible with desktop builds that only exposed a dark/light mode.
  z.strictObject({ mode: z.enum(["dark", "light"]) }),
]);

const DesktopShellSchema = z.strictObject({
  mode: z.enum(["desktop", "canvas"]),
});

const WindowBoundsSchema = z
  .object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();

const PanelLayoutSchema = z
  .object({
    order: z.array(z.string().max(32)).max(12),
    visible: z.record(z.string().max(32), z.boolean()),
    sizes: z.record(z.string().max(32), z.number().min(0).max(100)),
    touchedAt: z.number().int().nonnegative(),
  })
  .strict();

const PanelLayoutsSchema = z.record(z.string().max(256), PanelLayoutSchema);

export const MAX_INSTALLED_APP_WINDOW_STATES = 64;
const InstallIdKeySchema = z.uuid();
const InstalledAppWindowBoundsSchema = z.record(InstallIdKeySchema, WindowBoundsSchema)
  .refine((value) => Object.keys(value).length <= MAX_INSTALLED_APP_WINDOW_STATES);

const RecentsSchema = z.array(z.string().max(512)).max(50);

const ProfileSchema = z
  .object({
    previewPair: PreviewPairProfileBindingSchema.optional(),
    handle: z.string().min(1).max(64),
    userId: z.string().min(1).max(128),
    platformHost: z.string().min(1).max(256),
    runtimeSlot: z.string().min(1).max(64),
    displayName: z.string().max(256).optional(),
    imageUrl: z.string().url().max(2048).optional(),
    email: z.string().max(320).optional(),
  })
  .strict();

const DesktopUpdateReleaseSchema = DesktopReleaseNotesSchema.extend({
  shown: z.boolean(),
}).strict();

const KEY_SCHEMAS = {
  profile: ProfileSchema,
  windowBounds: WindowBoundsSchema,
  terminalWindowBounds: WindowBoundsSchema,
  installedAppWindowBounds: InstalledAppWindowBoundsSchema,
  installedAppsReopen: InstalledAppsReopenSchema,
  lastProjectSlug: z.string().max(256),
  panelLayouts: PanelLayoutsSchema,
  appearance: AppearanceSchema,
  desktopShell: DesktopShellSchema,
  studioShell: StudioShellPrefsV1Schema,
  firstRun: FirstRunStateV1Schema,
  terminalAppearance: TerminalAppearanceSchema,
  terminalFirstRunLook: FirstTerminalLookSchema,
  terminalFirstRunThemes: FirstTerminalImportedThemesSchema,
  recents: RecentsSchema,
  projectViews: ProjectViewsStateSchema,
  providerPreferences: ProviderPreferencesSchema,
  desktopUpdateRelease: DesktopUpdateReleaseSchema,
  keyboardShortcuts: ShortcutOverridesSchema,
  notificationDeviceId: z.uuid(),
  studioDeviceId: z.uuid(),
} as const;

export type LocalStoreKey = keyof typeof KEY_SCHEMAS;
export type LocalStoreValue<K extends LocalStoreKey> = z.infer<(typeof KEY_SCHEMAS)[K]>;
export type PanelLayout = z.infer<typeof PanelLayoutSchema>;

interface LocalStoreOptions {
  dir: string;
  clock?: () => number;
}

export interface LocalStore {
  get<K extends LocalStoreKey>(key: K): Promise<LocalStoreValue<K> | null>;
  set<K extends LocalStoreKey>(key: K, value: LocalStoreValue<K>): Promise<void>;
  setUnknown(key: LocalStoreKey, value: unknown): Promise<void>;
  delete(key: LocalStoreKey): Promise<void>;
  setPanelLayout(taskKey: string, layout: PanelLayout): Promise<void>;
  getInstalledAppWindowBounds(installId: string): Promise<LocalStoreValue<"windowBounds"> | null>;
  /** Saves (or, with null, forgets) one installed app's window state; the oldest beyond the cap are dropped. */
  setInstalledAppWindowBounds(installId: string, bounds: LocalStoreValue<"windowBounds"> | null): Promise<void>;
  acknowledgeDesktopUpdateRelease(version: string): Promise<boolean>;
  getStudioDeviceId(legacyDeviceId?: string): Promise<string>;
}

export function createLocalStore(options: LocalStoreOptions): LocalStore {
  const filePath = join(options.dir, "state.json");
  const clock = options.clock ?? Date.now;
  // Serialize writes so concurrent set() calls cannot interleave tmp files.
  let writeChain: Promise<void> = Promise.resolve();

  async function readState(): Promise<Record<string, unknown>> {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return {};
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        // Corrupt or unreadable state is recoverable: start fresh, keep the
        // bad file out of the way rather than crashing the app.
        console.warn(
          "[local-store] unreadable state file, starting fresh:",
          err instanceof Error ? err.message : String(err),
        );
      }
      return {};
    }
  }

  async function writeState(state: Record<string, unknown>): Promise<void> {
    await mkdir(options.dir, { recursive: true });
    const tmpPath = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmpPath, JSON.stringify(state, null, 2), "utf8");
    await rename(tmpPath, filePath);
  }

  function enqueue(mutate: (state: Record<string, unknown>) => void | false): Promise<void> {
    const task = writeChain.then(async () => {
      const state = await readState();
      if (mutate(state) !== false) await writeState(state);
    });
    // Keep the chain alive even if a write fails; the failure still
    // propagates to this call's awaiter.
    writeChain = task.catch(() => undefined);
    return task;
  }

  function prunePanelLayouts(
    layouts: Record<string, PanelLayout>,
    now: number,
  ): Record<string, PanelLayout> {
    const pruned: Record<string, PanelLayout> = {};
    for (const [key, layout] of Object.entries(layouts)) {
      if (now - layout.touchedAt <= PANEL_LAYOUT_MAX_AGE_MS) {
        pruned[key] = layout;
      }
    }
    return pruned;
  }

  return {
    async getStudioDeviceId(legacyDeviceId) {
      const fallback = KEY_SCHEMAS.studioDeviceId.safeParse(legacyDeviceId);
      let id: string | undefined;
      // Queue the initial read so the first caller adopts its ID even if filesystem reads finish out of order.
      await enqueue((state) => {
        const saved = KEY_SCHEMAS.studioDeviceId.safeParse(state.studioDeviceId);
        if (saved.success) {
          id = saved.data;
          return false;
        }
        id = fallback.success ? fallback.data : randomUUID();
        state.studioDeviceId = id;
      });
      return KEY_SCHEMAS.studioDeviceId.parse(id);
    },
    async get(key) {
      const state = await readState();
      const result = KEY_SCHEMAS[key].safeParse(state[key]);
      if (!result.success) return null;
      return result.data as LocalStoreValue<typeof key> | null;
    },

    async set(key, value) {
      const parsed = KEY_SCHEMAS[key].parse(value);
      await enqueue((state) => {
        state[key] = parsed;
      });
    },

    async setUnknown(key, value) {
      const parsed = KEY_SCHEMAS[key].parse(value);
      await enqueue((state) => {
        state[key] = parsed;
      });
    },

    async delete(key) {
      await enqueue((state) => {
        delete state[key];
      });
    },

    async setPanelLayout(taskKey, layout) {
      const parsedLayout = PanelLayoutSchema.parse(layout);
      await enqueue((state) => {
        const existing = PanelLayoutsSchema.safeParse(state.panelLayouts);
        const layouts = existing.success ? existing.data : {};
        layouts[taskKey.slice(0, 256)] = parsedLayout;
        state.panelLayouts = prunePanelLayouts(layouts, clock());
      });
    },

    async getInstalledAppWindowBounds(installId) {
      if (!InstallIdKeySchema.safeParse(installId).success) return null;
      const state = await readState();
      const all = InstalledAppWindowBoundsSchema.safeParse(state.installedAppWindowBounds);
      return all.success ? all.data[installId] ?? null : null;
    },

    async setInstalledAppWindowBounds(installId, bounds) {
      const id = InstallIdKeySchema.parse(installId);
      const parsedBounds = bounds === null ? null : WindowBoundsSchema.parse(bounds);
      await enqueue((state) => {
        const existing = InstalledAppWindowBoundsSchema.safeParse(state.installedAppWindowBounds);
        // Insertion order is recency: re-adding moves an install to the end.
        const entries = Object.entries(existing.success ? existing.data : {}).filter(([key]) => key !== id);
        if (parsedBounds) entries.push([id, parsedBounds]);
        state.installedAppWindowBounds = Object.fromEntries(entries.slice(-MAX_INSTALLED_APP_WINDOW_STATES));
      });
    },

    async acknowledgeDesktopUpdateRelease(version) {
      const parsedVersion = DesktopUpdateVersionSchema.parse(version);
      let acknowledged = false;
      await enqueue((state) => {
        const existing = DesktopUpdateReleaseSchema.safeParse(state.desktopUpdateRelease);
        if (!existing.success || existing.data.version !== parsedVersion) return;
        state.desktopUpdateRelease = { ...existing.data, shown: true };
        acknowledged = true;
      });
      return acknowledged;
    },
  };
}
