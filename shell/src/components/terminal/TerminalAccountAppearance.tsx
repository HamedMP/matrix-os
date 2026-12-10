"use client";

// The account terminal look in the Web Terminal (spec 2772 B1, B2; Figma 19.1).
// While studio_v2_terminals is on, `/api/terminal/appearance` answers and every
// open terminal follows the account look; the footer shows the theme gallery.
// With the flag off the route answers 503: nothing changes and the legacy
// picker stays (spec C2).
import { useCallback, useEffect, useId, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { xtermTheme } from "@matrix-os/terminal-themes";
import {
  createTerminalAppearanceSession,
  resetTerminalAppearanceSession,
  TerminalLooksPanel,
  useTerminalLooks,
  type AppearanceRequest,
  type TerminalLooks,
} from "@matrix-os/ui/terminal-appearance";
import { useSocket } from "@/hooks/useSocket";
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

// The shared look has one owner: the first mounted Terminal app loads it and
// publishes the controller the footers read. Closing a window hands ownership
// to the next one; only closing the last clears the account look.
let current: TerminalLooks | null = null;
const listeners = new Set<() => void>();
function publish(next: TerminalLooks | null): void {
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

/**
 * The account's terminal looks on Web with live change announcements; the Terminal owner below and Settings ›
 * Appearance (3g.13 Terminal) share it.
 */
export function useShellTerminalLooks(mode: "light" | "dark"): TerminalLooks {
  const { subscribe, connectionEpoch } = useSocket();
  // The gateway announces saves from other windows and devices on the owner's /ws.
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity: the hook resubscribes when this changes
  const changes = useCallback((onChange: (revision: number) => void) => subscribe((message) => {
    const event = message as { type?: unknown; revision?: unknown };
    if (event.type === "terminal-appearance:changed" && typeof event.revision === "number") onChange(event.revision);
  }), [subscribe]);
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity: the hook resubscribes when this changes
  const themeChanges = useCallback((onChange: () => void) => subscribe((message) => {
    if ((message as { type?: unknown }).type === "terminal-themes:changed") onChange();
  }), [subscribe]);
  // A reconnected /ws (new epoch) reloads the look and themes saved while it was down.
  return useTerminalLooks(shellAppearanceRequest, mode, { session, changes, themeChanges, connectionEpoch });
}

function AccountAppearanceOwner(): null {
  const theme = useTheme();
  const mode = theme.mode ?? (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
  const looks = useShellTerminalLooks(mode);
  const setAccount = useTerminalSettings((s) => s.setAccount);
  const { state, look } = looks;

  useEffect(() => {
    // While a new owner loads, the look the previous owner applied stays.
    if (state.status === "loading") return;
    if (state.status !== "ready" || !look) { setAccount(null); return; }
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
  }, [state, look, setAccount]);

  useEffect(() => { if (looks.state.status !== "loading") publish(looks); }, [looks]);
  return null;
}

/** The footer theme control: the Terminal looks panel when available, otherwise the legacy picker. */
export function TerminalThemeFooterControl({ fallback }: { fallback: ReactNode }): ReactElement {
  const looks = useSyncExternalStore(subscribe, () => current, () => null);
  const [open, setOpen] = useState(false);

  if (!looks || looks.state.status !== "ready") return <>{fallback}</>;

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
            padding: 16, borderRadius: 14,
            background: "var(--matrix-popover)", color: "var(--matrix-popover-fg)", border: "1px solid var(--matrix-border)",
            boxShadow: "0 16px 48px rgb(0 0 0 / 0.22)", zIndex: SHELL_Z_INDEX.popover,
          }}
        >
          <TerminalLooksPanel looks={looks} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
