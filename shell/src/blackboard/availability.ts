import { create } from "zustand";
import type { OsViewMode } from "@matrix-os/contracts";
import { offerBlackboardWhen, useDesktopMode } from "@/stores/desktop-mode";

const PROBE_TIMEOUT_MS = 5_000;

/**
 * Whether the gateway's blackboard gate is open for this owner. The gateway is
 * the single source of truth: it combines MATRIX_BLACKBOARD, the
 * blackboard-shell PostHog flag (through the platform) and preview runtimes.
 * Null until asked; the mode is offered only when true.
 */
export const useBlackboardAvailability = create<{ available: boolean | null }>(() => ({ available: null }));
offerBlackboardWhen(() => useBlackboardAvailability.getState().available === true);

const WEB_VIEW_MODES: readonly OsViewMode[] = ["desktop", "canvas"];
const WEB_VIEW_MODES_WITH_BLACKBOARD: readonly OsViewMode[] = ["desktop", "canvas", "blackboard"];

/** The views the Web view menu lists. Stable arrays, so selectors never allocate. */
export function useWebViewModes(): readonly OsViewMode[] {
  const available = useBlackboardAvailability((state) => state.available === true);
  return available ? WEB_VIEW_MODES_WITH_BLACKBOARD : WEB_VIEW_MODES;
}

/**
 * The hosted Electron shell keeps Desktop and Canvas only (spec 2797 rollout),
 * like Electron Desktop itself.
 */
export function blackboardCanRunHere(): boolean {
  return new URLSearchParams(window.location.search).get("embed") !== "electron"
    && !/\bElectron\//i.test(navigator.userAgent);
}

function settle(available: boolean): void {
  useBlackboardAvailability.setState({ available });
  if (!available && useDesktopMode.getState().mode === "blackboard") useDesktopMode.getState().setMode("desktop");
}

/** Where the blackboard is not offered: never asks, and a saved blackboard preference returns to Desktop. */
export function closeBlackboard(): void {
  settle(false);
}

/** Asks the gateway once. A closed gate also moves a saved blackboard preference back to Desktop. */
export async function probeBlackboardAvailability(gatewayUrl: string): Promise<void> {
  let available = false;
  try {
    const response = await fetch(`${gatewayUrl}/api/blackboard/space`, { cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    available = response.ok;
  } catch (error) {
    console.warn("[blackboard] availability check failed:", error instanceof Error ? error.name : "unknown");
  }
  settle(available);
}
