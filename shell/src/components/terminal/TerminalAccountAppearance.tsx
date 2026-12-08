"use client";

// The account terminal look in the Web Terminal (spec 2772 B1, B2; Figma 19.1).
// While studio_v2_terminals is on, `/api/terminal/appearance` answers and every
// open terminal follows the account look; the footer shows the theme gallery.
// With the flag off the route answers 503: nothing changes and the legacy
// picker stays (spec C2).
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import type { TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES, resolveTerminalTheme, xtermTheme } from "@matrix-os/terminal-themes";
import {
  createTerminalAppearanceSession,
  FontCursorBehavior,
  resetTerminalAppearanceSession,
  selectThemePatch,
  TerminalThemeGallery,
  ThemeSourceGroup,
  useTerminalAppearance,
  type AppearanceRequest,
  type TerminalAppearanceState,
} from "@matrix-os/ui/terminal-appearance";
import { useTheme } from "@/hooks/useTheme";
import { getGatewayUrl } from "@/lib/gateway";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { useTerminalSettings } from "@/stores/terminal-settings";

const REQUEST_TIMEOUT_MS = 10_000;

const shellAppearanceRequest: AppearanceRequest = (path, init) => fetch(`${getGatewayUrl()}${path}`, {
  method: init?.method ?? "GET",
  ...(init?.body ? { body: init.body, headers: { "content-type": "application/json" } } : {}),
  signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
});

interface AppearanceController {
  state: TerminalAppearanceState;
  update(patch: TerminalAppearancePatch): void;
  keepMine(): Promise<void>;
  acceptTheirs(): Promise<void>;
}

// The shared look has one owner: the first mounted Terminal app loads it and
// publishes the controller the footers read. Closing a window hands ownership
// to the next one; only closing the last clears the account look.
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

// The look's unsaved edits and open conflict outlive any one owner window.
const session = createTerminalAppearanceSession();

// Mounted Terminal apps in mount order; one entry per open Terminal window.
const instances: string[] = [];
const ownerListeners = new Set<() => void>();
function notifyOwners(): void {
  for (const listener of ownerListeners) listener();
}
function subscribeOwner(listener: () => void): () => void {
  ownerListeners.add(listener);
  return () => ownerListeners.delete(listener);
}
function currentOwner(): string | null {
  return instances[0] ?? null;
}

/** Mounted in every Terminal app; the first one owns loading and applying the account look. */
export function TerminalAccountAppearanceSync(): ReactElement | null {
  const id = useId();
  const setAccount = useTerminalSettings((s) => s.setAccount);
  useEffect(() => {
    instances.push(id);
    notifyOwners();
    return () => {
      instances.splice(instances.indexOf(id), 1);
      if (instances.length === 0) {
        setAccount(null);
        publish(null);
        resetTerminalAppearanceSession(session);
      }
      notifyOwners();
    };
  }, [id, setAccount]);
  const owner = useSyncExternalStore(subscribeOwner, currentOwner, () => null);
  return owner === id ? <AccountAppearanceOwner /> : null;
}

function AccountAppearanceOwner(): null {
  const appearance = useTerminalAppearance(shellAppearanceRequest, { refreshOnFocus: true, session });
  const theme = useTheme();
  const setAccount = useTerminalSettings((s) => s.setAccount);
  const mode = theme.mode ?? (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
  const { state } = appearance;

  useEffect(() => {
    // While a new owner loads, the look the previous owner applied stays.
    if (state.status === "loading") return;
    if (state.status !== "ready") { setAccount(null); return; }
    const look = resolveTerminalTheme({ appearance: state.appearance, mode });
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
      padding: state.appearance.padding,
      bell: state.appearance.bell,
    });
  }, [state, mode, setAccount]);

  const controller = useMemo<AppearanceController>(() => ({
    state, update: appearance.update, keepMine: appearance.keepMine, acceptTheirs: appearance.acceptTheirs,
  }), [state, appearance.update, appearance.keepMine, appearance.acceptTheirs]);
  useEffect(() => { if (controller.state.status !== "loading") publish(controller); }, [controller]);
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

  if (!controller || controller.state.status !== "ready") return <>{fallback}</>;
  const { state } = controller;
  const selected = accountThemeId ?? state.appearance.darkThemeId;

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label="Terminal theme"
          className="rounded px-2 py-1 text-xs"
          style={{ color: "var(--terminal-drawer-muted)" }}
        >
          Theme
        </button>
      </PopoverPrimitive.Trigger>
      {/* Portalled to <body> so the narrow, clipped sessions sidebar never cuts the panel off. */}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          role="dialog"
          aria-label="Terminal theme"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={16}
          style={{
            width: "min(560px, calc(100vw - 32px))", maxHeight: "min(70vh, var(--radix-popover-content-available-height))", overflowY: "auto",
            padding: 16, display: "flex", flexDirection: "column", gap: 16, borderRadius: 14,
            background: "var(--matrix-popover)", color: "var(--matrix-popover-fg)", border: "1px solid var(--matrix-border)",
            boxShadow: "0 16px 48px rgb(0 0 0 / 0.22)", zIndex: SHELL_Z_INDEX.popover,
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
          <ThemeSourceGroup appearance={state.appearance} themes={BUILTIN_TERMINAL_THEMES} onChange={controller.update} />
          <TerminalThemeGallery
            themes={BUILTIN_TERMINAL_THEMES}
            selectedId={selected}
            onSelect={(themeId) => {
              const theme = BUILTIN_TERMINAL_THEMES.find((candidate) => candidate.id === themeId);
              if (theme) controller.update(selectThemePatch(state.appearance, theme));
            }}
          />
          <FontCursorBehavior appearance={state.appearance} onChange={controller.update} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
