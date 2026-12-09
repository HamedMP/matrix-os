"use client";

import { createElement, useSyncExternalStore, type ComponentType, type ReactNode } from "react";

/**
 * The built-in window registry (spec 2787 C1, interfaces.md WS-9): a
 * workstream adds a built-in such as `__brain__` or `__discover__` with one
 * `registerBuiltinSurface(path, Component)` call, and both Web Desktop
 * (`DesktopWindow`) and Web Canvas (`CanvasWindow`) render it. A registered
 * `__…__` path never falls through to `AppViewer`, which would turn it into a
 * `/files/__…` request.
 *
 * Register from a module that `builtin-surface-mounts.ts` imports (one line per
 * workstream), so the surface exists before the first window restores.
 */

export interface BuiltinSurfaceProps {
  windowId: string;
  /** The window's full path, e.g. `__brain__` or `__brain__:inbox`. */
  path: string;
  title: string;
  /** Focused and visible. */
  active: boolean;
  /** Not minimized or hidden by the presentation. */
  visible: boolean;
  mobile: boolean;
  presentation: "desktop" | "canvas";
  close: () => void;
}

export type BuiltinSurfaceComponent = ComponentType<BuiltinSurfaceProps>;

const BUILTIN_PATH = /^__[a-z0-9][a-z0-9-]{0,62}__$/;
const MAX_BUILTIN_SURFACES = 64;
/** Paths each renderer already wires by hand; they cannot be replaced through the registry. */
const RESERVED_PATHS = new Set(["__terminal__", "__file-browser__", "__preview-window__", "__chat__", "__activity-monitor__"]);

const registry = new Map<string, BuiltinSurfaceComponent>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error: unknown) {
      console.warn("[builtin-surfaces] Listener failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

export class BuiltinSurfaceRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuiltinSurfaceRegistrationError";
  }
}

/** Registers `component` for `path` (and `path:<anything>`). Returns an unregister function. */
export function registerBuiltinSurface(path: string, component: BuiltinSurfaceComponent): () => void {
  if (!BUILTIN_PATH.test(path)) throw new BuiltinSurfaceRegistrationError(`Invalid built-in path: ${path}`);
  if (RESERVED_PATHS.has(path)) throw new BuiltinSurfaceRegistrationError(`Reserved built-in path: ${path}`);
  if (!registry.has(path) && registry.size >= MAX_BUILTIN_SURFACES) {
    throw new BuiltinSurfaceRegistrationError("Too many built-in surfaces");
  }
  registry.set(path, component);
  changed();
  return () => {
    if (registry.get(path) !== component) return;
    registry.delete(path);
    changed();
  };
}

function basePath(path: string): string {
  const separator = path.indexOf(":");
  return separator === -1 ? path : path.slice(0, separator);
}

export function builtinSurfaceFor(path: string): BuiltinSurfaceComponent | null {
  return registry.get(basePath(path)) ?? null;
}

export function isRegisteredBuiltinSurfacePath(path: string): boolean {
  return builtinSurfaceFor(path) !== null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when a surface registers after the window mounted (lazy modules). */
export function useBuiltinSurface(path: string): BuiltinSurfaceComponent | null {
  // The surface itself is the snapshot: a registry read outside the store hook is memoized on `path` by the
  // React Compiler (Next build), so a surface registered after mount would never appear on the Web.
  return useSyncExternalStore(subscribe, () => builtinSurfaceFor(path), () => builtinSurfaceFor(path));
}

/**
 * The one resolver line each renderer calls before its `AppViewer` fallback:
 * `renderRegisteredBuiltinSurface(...) ?? <AppViewer … />`.
 */
export function RegisteredBuiltinSurface(props: BuiltinSurfaceProps & { fallback: ReactNode }): ReactNode {
  const { fallback, ...surfaceProps } = props;
  const Surface = useBuiltinSurface(surfaceProps.path);
  if (!Surface) return fallback;
  return (
    <div className="h-full w-full overflow-hidden" data-builtin-surface={basePath(surfaceProps.path)}>
      {createElement(Surface, surfaceProps)}
    </div>
  );
}

/** Test-only: forget every registration. */
export function resetBuiltinSurfacesForTests(): void {
  registry.clear();
  changed();
}
