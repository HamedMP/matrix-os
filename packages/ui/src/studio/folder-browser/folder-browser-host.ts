import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { StudioComputerId, StudioFolderBrowserErrorCode, StudioFolderListPort } from "@matrix-os/contracts/studio";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import type { FolderModeDeps } from "../shell/inline-create-modes.js";

export interface StudioFolderBrowserInitialContext {
  computerId?: StudioComputerId;
  /** A direct computer-row intent stays on this target until the user chooses another. */
  requiredComputerId?: StudioComputerId;
  /** Canonical home-relative path on computerId. */
  path?: string;
  /** The exact host occurrence, if opening from a scoped surface. */
  signal?: AbortSignal;
}

export interface StudioFolderBrowserComputer {
  computerId: StudioComputerId;
  name: string;
  identity?: ComputerIdentity;
  availability: "ready" | "offline" | "ssh_auth_required" | "unavailable";
}

interface FolderShortcut {
  path: string;
  label: string;
}

export type StudioFolderBrowserOpenError = StudioFolderBrowserErrorCode | "register_failed";

export interface StudioFolderBrowserBinding extends StudioFolderListPort {
  key: string;
  signal: AbortSignal;
  /** Capture one binding for the chosen computer, retained for navigation and retries until it retires. */
  onChoose?(): StudioFolderBrowserBinding;
  normalizeAbsolutePath?(path: string, signal: AbortSignal): string | null | Promise<string | null>;
  recentFolders?: readonly FolderShortcut[];
  existingProjects?: readonly FolderShortcut[];
  openProject?(path: string, signal: AbortSignal): Promise<{ status: "opened" } | { status: "error"; code: StudioFolderBrowserOpenError }>;
  createFolderFor?(parentPath: string): FolderModeDeps["mkdir"] | null;
}

export interface StudioFolderBrowserHost {
  inventoryStatus?: "loading" | "unavailable";
  computers: readonly StudioFolderBrowserComputer[];
  bindingFor(computerId: StudioComputerId): StudioFolderBrowserBinding | null;
}

interface FolderBrowserRequest {
  id: number;
  initial: StudioFolderBrowserInitialContext;
  signal: AbortSignal;
}

export interface StudioFolderBrowserController {
  request: FolderBrowserRequest | null;
  open(initial?: StudioFolderBrowserInitialContext): void;
  close(restoreFocus?: boolean): void;
}

export function useStudioFolderBrowser(): StudioFolderBrowserController {
  const [request, setRequest] = useState<FolderBrowserRequest | null>(null);
  const active = useRef<AbortController | null>(null);
  const serial = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const restore = useRef(false);

  const close = useCallback((restoreFocus = true) => {
    const lifetime = active.current;
    if (!lifetime) return;
    active.current = null;
    restore.current = restoreFocus;
    lifetime.abort();
    setRequest(null);
  }, []);

  useLayoutEffect(() => () => active.current?.abort(), []);

  const open = useCallback((initial: StudioFolderBrowserInitialContext = {}) => {
    if (active.current || initial.signal?.aborted) return;
    const lifetime = new AbortController();
    active.current = lifetime;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const signal = initial.signal ? AbortSignal.any([lifetime.signal, initial.signal]) : lifetime.signal;
    setRequest({ id: ++serial.current, initial, signal });
  }, []);

  useLayoutEffect(() => {
    if (request) return;
    const target = restore.current ? opener.current : null;
    opener.current = null;
    restore.current = false;
    if (target) queueMicrotask(() => {
      if (!active.current && target.isConnected) target.focus();
    });
  }, [request]);

  return { request, open, close };
}
