// Everything a surface needs for the account terminal look (spec 2772 B1–B5):
// the appearance document, the owner's themes, the resolved look for the app's
// mode, and save/import. Shared by the Web Terminal and Electron Desktop so the
// two never derive the look differently.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { BUILTIN_TERMINAL_THEMES, resolveTerminalTheme, type AppColorMode, type ImportedTheme } from "@matrix-os/terminal-themes";
import type { AppearanceRequest } from "./appearance-client";
import type { ImportOutcome } from "./ImportThemesDialog";
import type { PaletteSave } from "./PaletteEditor";
import { createTerminalThemes, listTerminalThemes, updateTerminalTheme } from "./themes-client";
import { useTerminalAppearance, type TerminalAppearanceSession, type TerminalAppearanceState } from "./use-terminal-appearance";

export interface TerminalLooks {
  state: TerminalAppearanceState;
  /** Built-ins first, then the owner's user and imported themes. */
  themes: readonly TerminalTheme[];
  /** The look every terminal following the account uses now; null while unavailable (flag off). */
  look: TerminalTheme | null;
  update(patch: TerminalAppearancePatch): void;
  keepMine(): Promise<void>;
  acceptTheirs(): Promise<void>;
  saveTheme(save: PaletteSave): Promise<TerminalTheme | null>;
  importThemes(themes: ImportedTheme[]): Promise<ImportOutcome>;
}

const IMPORT_BATCH = 50;

export interface TerminalLooksOptions {
  /** Pass when several windows take turns owning the look, so unsaved edits survive a change of owner. */
  session?: TerminalAppearanceSession;
  /** The gateway's `terminal-appearance:changed` announcements (revision only). */
  changes?: (onChange: (revision: number) => void) => () => void;
  /** The gateway's `terminal-themes:changed` announcements: the owner's themes changed. */
  themeChanges?: (onChange: () => void) => () => void;
  /**
   * Grows each time the surface's gateway socket (re)connects. A change reloads
   * the look and the themes, so saves announced while disconnected are not missed.
   */
  connectionEpoch?: number;
}

export function useTerminalLooks(
  request: AppearanceRequest,
  mode: AppColorMode,
  options: TerminalLooksOptions = {},
): TerminalLooks {
  const appearance = useTerminalAppearance(request, {
    refreshOnFocus: true,
    ...(options.session ? { session: options.session } : {}),
    ...(options.changes ? { changes: options.changes } : {}),
  });
  const { state, reload } = appearance;
  const [userThemes, setUserThemes] = useState<readonly TerminalTheme[]>([]);
  const ready = state.status === "ready";

  // Only the newest list answer applies; an older one landing late never rewinds the themes.
  const themeLoads = useRef(0);
  const reloadThemes = useCallback(async (signal?: AbortSignal) => {
    const load = ++themeLoads.current;
    let themes: TerminalTheme[] | null = null;
    try {
      themes = await listTerminalThemes(request, signal);
    } catch (error: unknown) {
      if (!signal?.aborted) console.warn("[terminal-appearance] themes unavailable", error instanceof Error ? error.name : "unknown_error");
    }
    if (themes && !signal?.aborted && load === themeLoads.current) setUserThemes(themes);
  }, [request]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void reloadThemes(controller.signal);
    return () => controller.abort();
  }, [ready, reloadThemes]);

  const { themeChanges } = options;
  useEffect(() => {
    if (!themeChanges) return;
    return themeChanges(() => { void reloadThemes(); });
  }, [themeChanges, reloadThemes]);

  // The first epoch is the initial connection, which the mount load already covers.
  const { connectionEpoch } = options;
  const seenEpoch = useRef(connectionEpoch);
  useEffect(() => {
    if (connectionEpoch === undefined || connectionEpoch === seenEpoch.current) return;
    seenEpoch.current = connectionEpoch;
    void reload();
    if (ready) void reloadThemes();
  }, [connectionEpoch, ready, reload, reloadThemes]);

  const themes = useMemo(() => [...BUILTIN_TERMINAL_THEMES, ...userThemes], [userThemes]);
  const look = useMemo(
    () => (state.status === "ready" ? resolveTerminalTheme({ appearance: state.appearance, mode, themes: userThemes }) : null),
    [state, mode, userThemes],
  );

  // Another window may select a theme this one has not loaded yet: fetch the list again once per unknown id.
  const missingId = useMemo(() => {
    if (state.status !== "ready") return null;
    const known = new Set(themes.map((theme) => theme.id));
    const { lightThemeId, darkThemeId, pinnedThemeId } = state.appearance;
    return [lightThemeId, darkThemeId, pinnedThemeId].find((id) => !known.has(id)) ?? null;
  }, [state, themes]);
  const triedMissing = useRef(new Set<string>());
  useEffect(() => {
    if (!missingId || triedMissing.current.has(missingId)) return;
    if (triedMissing.current.size >= 64) triedMissing.current.clear();
    triedMissing.current.add(missingId);
    const controller = new AbortController();
    void reloadThemes(controller.signal);
    return () => controller.abort();
  }, [missingId, reloadThemes]);

  /** Never rejects: a failed save resolves null and the editor stays open. */
  const saveTheme = useCallback(async (save: PaletteSave): Promise<TerminalTheme | null> => {
    try {
      if (save.kind === "update") {
        const updated = await updateTerminalTheme(request, save.id, save.draft);
        await reloadThemes();
        return updated;
      }
      const result = await createTerminalThemes(request, [save.draft]);
      await reloadThemes();
      return "imported" in result ? result.imported[0] ?? null : null;
    } catch (error: unknown) {
      console.warn("[terminal-appearance] theme save failed", error instanceof Error ? error.name : "unknown_error");
      return null;
    }
  }, [request, reloadThemes]);

  const importThemes = useCallback(async (drafts: ImportedTheme[]): Promise<ImportOutcome> => {
    const outcome: ImportOutcome = { imported: 0, skipped: [] };
    // The route takes 50 per request; bigger imports go in order and stop on a full store.
    for (let start = 0; start < drafts.length; start += IMPORT_BATCH) {
      let result: Awaited<ReturnType<typeof createTerminalThemes>>;
      try {
        result = await createTerminalThemes(request, drafts.slice(start, start + IMPORT_BATCH));
      } catch (error: unknown) {
        console.warn("[terminal-appearance] theme import failed", error instanceof Error ? error.name : "unknown_error");
        outcome.skipped.push(...drafts.slice(start).map((draft, index) => ({ index: start + index, name: draft.name, reason: "unavailable" })));
        break;
      }
      if ("error" in result) {
        outcome.skipped.push(...drafts.slice(start).map((draft, index) => ({ index: start + index, name: draft.name, reason: result.error })));
        break;
      }
      outcome.imported += result.imported.length;
      outcome.skipped.push(...result.skipped.map((entry) => entry.index === undefined ? entry : { ...entry, index: start + entry.index }));
    }
    await reloadThemes();
    return outcome;
  }, [request, reloadThemes]);

  return {
    state, themes, look, saveTheme, importThemes,
    update: appearance.update, keepMine: appearance.keepMine, acceptTheirs: appearance.acceptTheirs,
  };
}
