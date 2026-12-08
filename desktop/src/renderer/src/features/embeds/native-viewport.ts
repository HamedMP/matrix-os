import { create } from "zustand";
import type { InvokeRequest } from "../../../../shared/ipc-contract";

type NativeBounds = InvokeRequest<"embed:set-bounds">["bounds"];

/**
 * D53: the usable area for native views. Talk reserves a bottom footer (WS-14 via WS-3's layout);
 * every native view is clipped to the window minus that footer so Pause and End stay reachable
 * while the views stay attached and interactive.
 */
interface NativeViewportState {
  bottomInset: number;
  /** Bumped by every reserve and release; an apply for an older generation is stale. */
  generation: number;
  /** Intended-active native hosts (also those an overlay lease detached). */
  intendedActiveHosts: number;
}

export const useNativeViewport = create<NativeViewportState>(() => ({ bottomInset: 0, generation: 0, intendedActiveHosts: 0 }));

/** True while at least one native view is meant to be shown. */
export function useNativeHostActive(): boolean {
  return useNativeViewport((state) => state.intendedActiveHosts > 0);
}

/**
 * A view's bounds with everything under the reserved footer cut off (CSS px). Only the bottom is
 * cut: Electron already clips views at the window edges, and moving a view's origin (left or top)
 * would shift its page out of line with its window, e.g. a Canvas window partly off-screen.
 * With no reservation the bounds are unchanged.
 */
export function clipNativeBounds(bounds: NativeBounds, viewport: { width: number; height: number }, bottomInset: number): NativeBounds {
  if (!(bottomInset > 0)) return bounds;
  const usableBottom = Math.max(0, viewport.height - bottomInset);
  const height = Math.min(bounds.height, Math.max(0, usableBottom - bounds.y));
  return height === bounds.height ? bounds : { ...bounds, height };
}

/** Clips with the current reservation and window size. */
export function clipToNativeViewport(bounds: NativeBounds): NativeBounds {
  return clipNativeBounds(bounds, { width: window.innerWidth, height: window.innerHeight }, useNativeViewport.getState().bottomInset);
}

/** A mounted host's re-apply: sends its clipped bounds, resolving whether main accepted them. */
type HostApply = () => Promise<boolean>;

// Hosts are mounted EmbedHosts (one per native view, capped by the main process's view cap);
// the bound guards against a leak if an unmount path is ever skipped.
const MAX_HOSTS = 256;
const hosts = new Map<symbol, HostApply>();

function updateHostCount(): void {
  useNativeViewport.setState({ intendedActiveHosts: hosts.size });
}

/** Registers an intended-active native host; returns its unregister. */
export function registerNativeHost(apply: HostApply): () => void {
  const key = Symbol("native-host");
  if (hosts.size >= MAX_HOSTS) {
    const oldest = hosts.keys().next().value;
    if (oldest !== undefined) hosts.delete(oldest);
    console.warn("[embeds] native host registry at capacity; evicted the oldest host");
  }
  hosts.set(key, apply);
  updateHostCount();
  return () => {
    hosts.delete(key);
    updateHostCount();
  };
}

async function applyGeneration(generation: number): Promise<boolean> {
  const results = await Promise.all([...hosts.values()].map((apply) => apply().catch((error: unknown) => {
    console.warn("[embeds] native bounds apply failed:", error instanceof Error ? error.name : "UnknownError");
    return false;
  })));
  return useNativeViewport.getState().generation === generation && results.every(Boolean);
}

/** Reserve the bottom `bottom` CSS px of the window from every native view (Talk footer). */
export function reserveNativeViewport(insets: { bottom: number }): { applied: Promise<boolean>; release(): void } {
  const bottom = Number.isFinite(insets.bottom) ? Math.max(0, Math.round(insets.bottom)) : 0;
  const generation = useNativeViewport.getState().generation + 1;
  useNativeViewport.setState({ bottomInset: bottom, generation });
  const applied = applyGeneration(generation);
  let released = false;
  return {
    applied,
    release() {
      if (released) return;
      released = true;
      // A newer reservation owns the viewport now; releasing this one must not undo it.
      if (useNativeViewport.getState().generation !== generation) return;
      const next = generation + 1;
      useNativeViewport.setState({ bottomInset: 0, generation: next });
      void applyGeneration(next);
    },
  };
}

export function resetNativeViewportForTests(): void {
  hosts.clear();
  useNativeViewport.setState({ bottomInset: 0, generation: 0, intendedActiveHosts: 0 });
}
