import { lazy, type ComponentType, type LazyExoticComponent } from "react";

/**
 * Code-split a heavy feature component (a terminal surface with xterm, the Files browser, a
 * Settings page) without making navigation wait for it.
 *
 *   const TerminalSurface = lazyPreloaded(() => import("./TerminalSurface"), "TerminalSurface");
 *   surfaces: { terminal: { icon, component: TerminalSurface } }
 *
 * The chunk is left out of the start-up bundle, then fetched while the window is idle right
 * after the first paint, so by the time someone clicks, it is already there. The shell wraps
 * every sidebar, home, surface, panel and overlay in <Suspense fallback={null}>: no spinner.
 */
type Loader = () => Promise<Record<string, unknown>>;

const pending = new Set<() => Promise<unknown>>();
let scheduled = false;

export type PreloadedComponent<P> = LazyExoticComponent<ComponentType<P>> & { preload(): Promise<unknown> };

export function lazyPreloaded<P extends object>(load: Loader, exportName = "default"): PreloadedComponent<P> {
  let promise: Promise<{ default: ComponentType<P> }> | null = null;
  const preload = () => {
    promise ??= load().then((module) => {
      const component = module[exportName];
      if (typeof component !== "function" && (typeof component !== "object" || component === null)) {
        throw new Error(`lazyPreloaded: module has no export "${exportName}"`);
      }
      return { default: component as ComponentType<P> };
    });
    promise.catch((error: unknown) => {
      // A failed chunk fetch (offline, rebuilt dev server) retries on the next render.
      console.error("[studio] lazy chunk failed", error instanceof Error ? error.message : "UnknownError");
      promise = null;
    });
    return promise;
  };
  const component = lazy(preload) as PreloadedComponent<P>;
  component.preload = preload;
  pending.add(preload);
  scheduleIdlePreload();
  return component;
}

const idle = (callback: () => void) => {
  if (typeof window === "undefined") return;
  if ("requestIdleCallback" in window) window.requestIdleCallback(callback, { timeout: 2000 });
  else setTimeout(callback, 200);
};

function scheduleIdlePreload(): void {
  if (scheduled || typeof window === "undefined") return;
  scheduled = true;
  // After the first paint: one chunk per idle slice, so start-up input stays responsive.
  const next = () => {
    const [preload] = pending;
    if (!preload) { scheduled = false; return; }
    pending.delete(preload);
    // A failure is logged by preload itself; carry on with the next chunk either way.
    void preload().then(() => idle(next), () => idle(next));
  };
  const start = () => idle(next);
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
