import {
  DEFAULT_TERMINAL_APPEARANCE, TerminalAppearanceDocumentSchema,
  type TerminalAppearance, type TerminalAppearanceDocument, type TerminalAppearancePatch,
} from "@matrix-os/contracts/terminal-appearance";
import { TerminalThemeSchema, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID, resolveTerminalTheme, xtermTheme } from "./terminal-themes";
import type { ITheme } from "@xterm/xterm";
import { z } from "zod/v4";
import { create } from "zustand";
import { currentBearer } from "@/platform/client";

/**
 * The account's terminal appearance (spec 2772, gateway `/api/terminal/appearance` and
 * `/api/terminal/themes`): which look terminals use in Light and Dark, or one pinned look.
 * Settings › Terminal edits it (revision-checked); every pane reads it. The default (follow the
 * app, Matrix Light / Matrix Night) keeps the Figma `term/*` tokens, so nothing changes until
 * the person picks another look.
 */

const TIMEOUT_MS = 10_000;
const ThemesSchema = z.object({ themes: z.array(TerminalThemeSchema).max(200) });

export type AppearanceStatus = "idle" | "loading" | "ready" | "unavailable";

interface AppearanceState {
  status: AppearanceStatus;
  doc: TerminalAppearanceDocument | null;
  themes: readonly TerminalTheme[];
  saving: boolean;
  load(): Promise<void>;
  patch(patch: TerminalAppearancePatch): Promise<boolean>;
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${await currentBearer()}`);
  if (init.body) headers.set("content-type", "application/json");
  return fetch(path, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

const mutationId = () => `studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

let loading: Promise<void> | null = null;

export const useTerminalAppearance = create<AppearanceState>((set, get) => ({
  status: "idle",
  doc: null,
  themes: [],
  saving: false,
  load() {
    loading ??= (async () => {
      if (get().status === "idle") set({ status: "loading" });
      try {
        const [appearance, themes] = await Promise.all([call("/api/terminal/appearance"), call("/api/terminal/themes")]);
        if (!appearance.ok) throw new Error(`appearance ${appearance.status}`);
        const doc = TerminalAppearanceDocumentSchema.parse(await appearance.json());
        const list = themes.ok ? ThemesSchema.parse(await themes.json()).themes : [];
        set({ status: "ready", doc, themes: list });
      } catch (error: unknown) {
        console.warn("[studio] terminal appearance unavailable", error instanceof Error ? error.message : "unknown");
        if (!get().doc) set({ status: "unavailable" });
      } finally {
        loading = null;
      }
    })();
    return loading;
  },
  async patch(patch) {
    const doc = get().doc;
    if (!doc) return false;
    const previous = doc;
    // Show the choice at once; the server's answer (or the old value) replaces it.
    set({ saving: true, doc: { ...doc, appearance: { ...doc.appearance, ...patch, font: { ...doc.appearance.font, ...patch.font }, cursor: { ...doc.appearance.cursor, ...patch.cursor } } } });
    try {
      const response = await call("/api/terminal/appearance", {
        method: "PATCH",
        body: JSON.stringify({ baseRevision: previous.revision, mutationId: mutationId(), patch }),
      });
      if (response.status === 409) {
        // Changed elsewhere: take the latest and let the person choose again.
        set({ doc: previous });
        await get().load();
        return false;
      }
      if (!response.ok) throw new Error(`appearance patch ${response.status}`);
      set({ doc: TerminalAppearanceDocumentSchema.parse(await response.json()) });
      return true;
    } catch (error: unknown) {
      console.warn("[studio] terminal appearance not saved", error instanceof Error ? error.message : "unknown");
      set({ doc: previous });
      return false;
    } finally {
      set({ saving: false });
    }
  },
}));

export const currentAppearance = (): TerminalAppearance => useTerminalAppearance.getState().doc?.appearance ?? DEFAULT_TERMINAL_APPEARANCE;

/** True when the appearance is the design default, which the Figma `term/*` tokens draw. */
export function isDefaultLook(appearance: Pick<TerminalAppearance, "themeSource" | "lightThemeId" | "darkThemeId">): boolean {
  return appearance.themeSource === "follow" && appearance.lightThemeId === DEFAULT_LIGHT_THEME_ID && appearance.darkThemeId === DEFAULT_DARK_THEME_ID;
}

/** The look a pane shows in this mode, or null for the design default (read from the CSS tokens). */
export function chosenXtermTheme(mode: "light" | "dark", appearance: TerminalAppearance = currentAppearance(), themes = useTerminalAppearance.getState().themes): ITheme | null {
  if (isDefaultLook(appearance)) return null;
  return xtermTheme(resolveTerminalTheme({ appearance, mode, themes }));
}
