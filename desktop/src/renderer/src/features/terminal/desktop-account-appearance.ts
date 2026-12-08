// The account terminal look on Electron Desktop (spec 2772 B1/B2 surface parity).
// Same appearance document and resolution as the Web Terminal, through the
// desktop's authenticated ApiClient. With studio_v2_terminals off the gateway
// answers 503: the account look stays null and the existing picker applies.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { xtermTheme } from "@matrix-os/terminal-themes";
import { useTerminalLooks, type AppearanceRequest, type TerminalLooks } from "@matrix-os/ui/terminal-appearance";
import type { ApiClient } from "../../lib/api";
import { getKernelSocket } from "../../lib/kernel-wiring";
import { RUNTIME_RECONNECTED_EVENT } from "../../lib/runtime-compatibility";
import { AppError } from "../../../../shared/app-error";
import { useAppearance } from "../../stores/appearance";
import { useTerminalAppearance } from "../../stores/terminal-appearance";

type AccountApi = Pick<ApiClient, "get" | "patch" | "post" | "put" | "delete">;

/** The injected transport the shared appearance hook expects, over the desktop ApiClient. */
export function desktopAppearanceRequest(api: AccountApi): AppearanceRequest {
  return async (path, init) => {
    const method = init?.method ?? "GET";
    const body: unknown = init?.body ? JSON.parse(init.body) : undefined;
    try {
      const result = method === "GET" ? await api.get(path)
        : method === "PATCH" ? await api.patch(path, body)
          : method === "POST" ? await api.post(path, body)
            : method === "PUT" ? await api.put(path, body)
              : await api.delete(path);
      return new Response(JSON.stringify(result ?? {}), { status: method === "POST" ? 201 : 200, headers: { "content-type": "application/json" } });
    } catch (error: unknown) {
      if (error instanceof AppError && error.httpStatus) {
        // The conflict body's revision is re-read by the hook before keeping the user's value.
        const payload = error.detail === "terminal_appearance_conflict"
          ? { error: "terminal_appearance_conflict", latestRevision: 0 }
          : { error: error.detail ?? "unavailable" };
        return new Response(JSON.stringify(payload), { status: error.httpStatus, headers: { "content-type": "application/json" } });
      }
      throw error;
    }
  };
}

// One controller per renderer; the header's theme button reads it.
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

/** The account looks controller while studio_v2_terminals is on; null otherwise. */
export function useDesktopTerminalLooks(): TerminalLooks | null {
  const looks = useSyncExternalStore(subscribe, () => current, () => null);
  return looks && looks.state.status === "ready" ? looks : null;
}

const unavailable: AppearanceRequest = async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });

/**
 * Messages on the current kernel socket. wireKernel() replaces the socket on a runtime
 * switch or re-auth, and every socket announces its connection with
 * RUNTIME_RECONNECTED_EVENT: on that signal the subscription moves to the new socket.
 */
function followKernelSocket(onMessage: (message: unknown) => void): () => void {
  let socket = getKernelSocket();
  let unsubscribe = socket?.subscribe(onMessage) ?? null;
  const onConnected = () => {
    const next = getKernelSocket();
    if (next === socket) return;
    unsubscribe?.();
    socket = next;
    unsubscribe = next?.subscribe(onMessage) ?? null;
  };
  window.addEventListener(RUNTIME_RECONNECTED_EVENT, onConnected);
  return () => {
    window.removeEventListener(RUNTIME_RECONNECTED_EVENT, onConnected);
    unsubscribe?.();
  };
}

/** Saves from other windows and devices, announced on the kernel socket. */
function kernelAppearanceChanges(onChange: (revision: number) => void): () => void {
  return followKernelSocket((message) => {
    const event = message as { type?: unknown; revision?: unknown };
    if (event.type === "terminal-appearance:changed" && typeof event.revision === "number") onChange(event.revision);
  });
}

/** The owner's themes changed (an edited palette, an import, a delete). */
function kernelThemeChanges(onChange: () => void): () => void {
  return followKernelSocket((message) => {
    if ((message as { type?: unknown }).type === "terminal-themes:changed") onChange();
  });
}

/** Grows each time a kernel socket (re)connects, so the look reloads what changed while it was down. */
function useKernelConnectionEpoch(): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const bump = () => setEpoch((value) => value + 1);
    window.addEventListener(RUNTIME_RECONNECTED_EVENT, bump);
    return () => window.removeEventListener(RUNTIME_RECONNECTED_EVENT, bump);
  }, []);
  return epoch;
}

/** Mounted once in MissionControl (signed-in window): applies the account look to every Electron terminal. */
export function useDesktopAccountTerminalAppearance(api: AccountApi | null): void {
  // One transport per client, so the appearance hook does not reload every render.
  const request = useMemo(() => (api ? desktopAppearanceRequest(api) : unavailable), [api]);
  const mode = useAppearance((s) => s.resolvedMode);
  const connectionEpoch = useKernelConnectionEpoch();
  const looks = useTerminalLooks(request, mode === "light" ? "light" : "dark", {
    changes: kernelAppearanceChanges, themeChanges: kernelThemeChanges, connectionEpoch,
  });
  const setAccount = useTerminalAppearance((s) => s.setAccount);
  const { look, state } = looks;
  const appearance = state.status === "ready" ? state.appearance : null;
  useEffect(() => {
    setAccount(look && appearance ? {
      themeId: look.id,
      xtermTheme: xtermTheme(look),
      font: appearance.font,
      cursor: appearance.cursor,
      scrollback: appearance.scrollbackLines,
      optionAsMeta: appearance.optionAsMeta,
    } : null);
  }, [look, appearance, setAccount]);
  useEffect(() => () => setAccount(null), [setAccount]);
  useEffect(() => { publish(looks); }, [looks]);
  useEffect(() => () => publish(null), []);
}
