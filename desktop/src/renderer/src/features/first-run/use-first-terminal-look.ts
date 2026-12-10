import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES, resolveTerminalTheme, xtermTheme } from "@matrix-os/terminal-themes";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import type { FirstRunLookSelection } from "@matrix-os/ui/terminal-appearance";
import { FirstTerminalImportedThemesSchema, FirstTerminalLookSchema, MAX_FIRST_RUN_IMPORTED_THEMES } from "../../../../shared/terminal-first-run-look";
import { useAppearance } from "../../stores/appearance";
import { invoke } from "../../lib/operator";

export function useFirstTerminalLook(enabled: boolean) {
  const [selection, setSelection] = useState<FirstRunLookSelection | null | undefined>();
  const [importedThemes, setImportedThemes] = useState<TerminalTheme[]>([]);
  const [savingError, setSavingError] = useState(false);
  const writing = useRef(false);
  const mode = useAppearance((state) => state.resolvedMode);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.all([
      invoke("state:get", { key: "terminalFirstRunLook" }),
      invoke("state:get", { key: "terminalFirstRunThemes" }),
    ]).then(([look, themes]) => {
      if (!active) return;
      setSelection(FirstTerminalLookSchema.safeParse(look.value).data ?? null);
      setImportedThemes(FirstTerminalImportedThemesSchema.safeParse(themes.value).data ?? []);
    }, (error: unknown) => {
      console.warn("[first-run] terminal look unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setSelection(null);
    });
    return () => { active = false; };
  }, [enabled]);

  const theme = useMemo(() => {
    if (!enabled || !selection) return undefined;
    const chosen = BUILTIN_TERMINAL_THEMES.find(({ id }) => id === selection.themeId)
      ?? importedThemes.find(({ id }) => id === selection.themeId);
    return xtermTheme(resolveTerminalTheme({
      appearance: DEFAULT_TERMINAL_APPEARANCE, mode, themes: importedThemes,
      overrideId: !selection.followAppTheme || chosen?.base === mode ? selection.themeId : undefined,
    }));
  }, [enabled, importedThemes, mode, selection]);

  async function save(next: FirstRunLookSelection) {
    if (writing.current) return false;
    writing.current = true;
    setSavingError(false);
    try {
      const { ok } = await invoke("state:set", { key: "terminalFirstRunLook", value: FirstTerminalLookSchema.parse(next) });
      if (!ok) throw new Error("Terminal look could not be saved");
      setSelection(next);
      return true;
    } catch (error: unknown) {
      console.warn("[first-run] terminal look save failed", error instanceof Error ? error.name : "UnknownError");
      setSavingError(true);
      return false;
    } finally {
      writing.current = false;
    }
  }

  async function importGhostty(themes: readonly Omit<TerminalTheme, "id">[]) {
    if (writing.current) return false;
    writing.current = true;
    setSavingError(false);
    try {
      const available = MAX_FIRST_RUN_IMPORTED_THEMES - importedThemes.length;
      const added = themes.slice(0, available).map(theme => ({ ...theme, id: `ghostty-${crypto.randomUUID()}` }));
      const next = FirstTerminalImportedThemesSchema.parse([...importedThemes, ...added]);
      const { ok } = await invoke("state:set", { key: "terminalFirstRunThemes", value: next });
      if (!ok) throw new Error("Terminal themes could not be saved");
      setImportedThemes(next);
      return true;
    } catch (error: unknown) {
      console.warn("[first-run] terminal import failed", error instanceof Error ? error.name : "UnknownError");
      setSavingError(true);
      return false;
    } finally {
      writing.current = false;
    }
  }

  return { theme, selection, importedThemes, savingError, save, importGhostty };
}
