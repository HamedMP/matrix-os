"use client";

// The account terminal look in the Web Terminal (spec 2772 B1, B2; Figma 19.1).
// While studio_v2_terminals is on, `/api/terminal/appearance` answers and every
// open terminal follows the account look; the footer shows the theme gallery.
// With the flag off the route answers 503: nothing changes and the legacy
// picker stays (spec C2).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import type { TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES, resolveTerminalTheme, xtermTheme } from "@matrix-os/terminal-themes";
import {
  createTerminalThemes,
  FontCursorBehavior,
  ImportThemesDialog,
  type ImportOutcome,
  listTerminalThemes,
  PaletteEditor,
  selectThemePatch,
  updateTerminalTheme,
  type PaletteSave,
  TerminalThemeGallery,
  ThemeSourceGroup,
  useTerminalAppearance,
  type AppearanceRequest,
  type TerminalAppearanceState,
} from "@matrix-os/ui/terminal-appearance";
import { useTheme } from "@/hooks/useTheme";
import { getGatewayUrl } from "@/lib/gateway";
import { useTerminalSettings } from "@/stores/terminal-settings";

const REQUEST_TIMEOUT_MS = 10_000;

const shellAppearanceRequest: AppearanceRequest = (path, init) => fetch(`${getGatewayUrl()}${path}`, {
  method: init?.method ?? "GET",
  ...(init?.body ? { body: init.body, headers: { "content-type": "application/json" } } : {}),
  signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
});

interface AppearanceController {
  state: TerminalAppearanceState;
  /** Built-ins first, then the owner's user and imported themes. */
  themes: readonly TerminalTheme[];
  saveTheme(save: PaletteSave): Promise<TerminalTheme | null>;
  importThemes(themes: Array<Omit<TerminalTheme, "id" | "source"> & { source: "imported" }>): Promise<ImportOutcome>;
  update(patch: TerminalAppearancePatch): void;
  keepMine(): Promise<void>;
  acceptTheirs(): Promise<void>;
}

// One controller per Terminal app; the footer reads it. At most a few listeners (mounted footers).
let current: AppearanceController | null = null;
const listeners = new Set<() => void>();
function publish(next: AppearanceController | null): void {
  current = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Mounted once in the Terminal app: loads the account appearance and applies it to every pane. */
export function TerminalAccountAppearanceSync(): null {
  const appearance = useTerminalAppearance(shellAppearanceRequest, { refreshOnFocus: true });
  const theme = useTheme();
  const setAccount = useTerminalSettings((s) => s.setAccount);
  const mode = theme.mode ?? (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
  const { state } = appearance;
  const [userThemes, setUserThemes] = useState<readonly TerminalTheme[]>([]);
  const ready = state.status === "ready";

  const reloadThemes = useCallback(async (signal?: AbortSignal) => {
    const themes = await listTerminalThemes(shellAppearanceRequest, signal).catch((error: unknown) => {
      if (!signal?.aborted) console.warn("[terminal] themes unavailable", error instanceof Error ? error.name : "unknown_error");
      return null;
    });
    if (themes && !signal?.aborted) setUserThemes(themes);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void reloadThemes(controller.signal);
    return () => controller.abort();
  }, [ready, reloadThemes]);

  const themes = useMemo(() => [...BUILTIN_TERMINAL_THEMES, ...userThemes], [userThemes]);

  const saveTheme = useCallback(async (save: PaletteSave): Promise<TerminalTheme | null> => {
    if (save.kind === "update") {
      const updated = await updateTerminalTheme(shellAppearanceRequest, save.id, save.draft);
      await reloadThemes();
      return updated;
    }
    const result = await createTerminalThemes(shellAppearanceRequest, [save.draft]);
    await reloadThemes();
    return "imported" in result ? result.imported[0] ?? null : null;
  }, [reloadThemes]);

  const importThemes = useCallback(async (drafts: Array<Omit<TerminalTheme, "id" | "source"> & { source: "imported" }>): Promise<ImportOutcome> => {
    const outcome: ImportOutcome = { imported: 0, skipped: [] };
    // The route takes 50 per request; bigger imports go in order, stopping on a full store.
    for (let start = 0; start < drafts.length; start += 50) {
      const batch = drafts.slice(start, start + 50);
      const result = await createTerminalThemes(shellAppearanceRequest, batch);
      if ("error" in result) {
        outcome.skipped.push(...drafts.slice(start).map((draft) => ({ name: draft.name, reason: result.error })));
        break;
      }
      outcome.imported += result.imported.length;
      outcome.skipped.push(...result.skipped);
    }
    await reloadThemes();
    return outcome;
  }, [reloadThemes]);

  useEffect(() => {
    if (state.status !== "ready") { setAccount(null); return; }
    const look = resolveTerminalTheme({ appearance: state.appearance, mode, themes: userThemes });
    setAccount({
      themeId: look.id,
      xtermTheme: xtermTheme(look),
      fontFamily: state.appearance.font.family,
      fontSize: state.appearance.font.size,
      ligatures: state.appearance.font.ligatures,
      cursorStyle: state.appearance.cursor.style,
      cursorBlink: state.appearance.cursor.blink,
      lineHeight: state.appearance.font.lineHeight,
      scrollback: state.appearance.scrollbackLines,
      optionAsMeta: state.appearance.optionAsMeta,
    });
  }, [state, mode, setAccount, userThemes]);

  useEffect(() => () => setAccount(null), [setAccount]);

  const controller = useMemo<AppearanceController>(() => ({
    state, themes, saveTheme, importThemes, update: appearance.update, keepMine: appearance.keepMine, acceptTheirs: appearance.acceptTheirs,
  }), [state, themes, saveTheme, importThemes, appearance.update, appearance.keepMine, appearance.acceptTheirs]);
  useEffect(() => { publish(controller); }, [controller]);
  useEffect(() => () => publish(null), []);
  return null;
}

function useAppearanceController(): AppearanceController | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** The footer theme control: the account gallery when available, otherwise the legacy picker. */
export function TerminalThemeFooterControl({ fallback }: { fallback: ReactNode }): ReactElement {
  const controller = useAppearanceController();
  const accountThemeId = useTerminalSettings((s) => s.account?.themeId ?? null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<TerminalTheme | null>(null);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (panelRef.current && event.target instanceof Node && !panelRef.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!controller || controller.state.status !== "ready") return <>{fallback}</>;
  const { state } = controller;
  const selected = accountThemeId ?? state.appearance.darkThemeId;

  return (
    <div ref={panelRef} style={{ position: "relative" }}>
      <button
        type="button"
        aria-label="Terminal theme"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="rounded px-2 py-1 text-xs"
        style={{ color: "var(--terminal-drawer-muted)" }}
      >
        Theme
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Terminal theme"
          style={{
            position: "absolute", bottom: "calc(100% + 8px)", left: 0, width: "min(560px, 80vw)", maxHeight: "70vh", overflowY: "auto",
            padding: 16, display: "flex", flexDirection: "column", gap: 16, borderRadius: 14,
            background: "var(--matrix-popover)", color: "var(--matrix-popover-fg)", border: "1px solid var(--matrix-border)",
            boxShadow: "0 16px 48px rgb(0 0 0 / 0.22)", zIndex: 40,
          }}
        >
          {state.conflict ? (
            <div role="alert" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
              <span style={{ flex: 1 }}>Changed on another device</span>
              <button type="button" onClick={() => { void controller.keepMine(); }}>Keep mine</button>
              <button type="button" onClick={() => { void controller.acceptTheirs(); }}>Use theirs</button>
            </div>
          ) : null}
          {state.error ? <div role="status" style={{ fontSize: 12, color: "var(--matrix-destructive)" }}>Couldn't save. Your change is kept here; try again.</div> : null}
          <ThemeSourceGroup appearance={state.appearance} themes={controller.themes} onChange={controller.update} />
          <TerminalThemeGallery
            themes={controller.themes}
            selectedId={selected}
            onImport={() => setImporting(true)}
            onSelect={(themeId) => {
              const theme = controller.themes.find((candidate) => candidate.id === themeId);
              if (theme) controller.update(selectThemePatch(state.appearance, theme));
            }}
          />
          {importing ? (
            <ImportThemesDialog onImport={controller.importThemes} onClose={() => setImporting(false)} />
          ) : null}
          {editing ? (
            <PaletteEditor
              key={editing.id}
              theme={editing}
              saving={saving}
              onCancel={() => setEditing(null)}
              onSave={(save) => {
                setSaving(true);
                void controller.saveTheme(save).then((saved) => {
                  setSaving(false);
                  if (!saved) return;
                  setEditing(null);
                  controller.update(selectThemePatch(state.appearance, saved));
                });
              }}
            />
          ) : (
            <button type="button" className="matrix-terminal-theme-gallery__action" style={{ alignSelf: "flex-start" }}
              onClick={() => setEditing(controller.themes.find((theme) => theme.id === selected) ?? null)}>
              Edit colors
            </button>
          )}
          <FontCursorBehavior appearance={state.appearance} onChange={controller.update} />
        </div>
      ) : null}
    </div>
  );
}
