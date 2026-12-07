import { create } from "zustand";
import { getGatewayUrl } from "@/lib/gateway";
import {
  OsViewStateConflictExhaustedError,
  confirmedWebOsViewDesktopIcons,
  patchWebOsViewState,
  resetWebOsViewStateClientForTests,
} from "@/lib/os-view-state-client";
import { DEFAULT_PINNED_APPS } from "@/lib/builtin-apps";
import {
  findOpenOsViewDesktopSlot,
  normalizeOsViewDesktopIcons,
  restoreTidiedOsViewDesktopIcons,
  tidyShownOsViewDesktopIcons,
  type OsViewDesktopAddResult,
  type OsViewDesktopBounds,
} from "@matrix-os/contracts";

export interface DockConfig {
  position: "left" | "right" | "bottom";
  size: number;
  iconSize: number;
  autoHide: boolean;
}

export interface DockOrder {
  userApps?: string[];
  systemApps?: string[];
}

export interface DesktopIconPlacement {
  path: string;
  x: number;
  y: number;
}

const MAX_DESKTOP_ICONS = 512;
const MAX_PIN_REFERENCES = 512;
const MAX_DESKTOP_COORDINATE = 16_384;
const OS_VIEW_CONFLICT_RETRY_MS = 2_000;

export interface TidiedDesktopIcons {
  previous: DesktopIconPlacement[];
  tidied: DesktopIconPlacement[];
}

interface DesktopConfigStore {
  dock: DockConfig;
  pinnedApps: string[];
  dockOrder: DockOrder | undefined;
  desktopIcons: DesktopIconPlacement[] | undefined;
  setDock: (dock: DockConfig) => void;
  setPinnedApps: (apps: string[]) => void;
  setDockOrder: (order: DockOrder | undefined) => void;
  primeDesktopIcons: (icons: DesktopIconPlacement[]) => void;
  setDesktopIcons: (icons: DesktopIconPlacement[] | undefined, expectedHydrationRevision?: number) => void;
  moveDesktopIcon: (path: string, x: number, y: number) => void;
  removeDesktopIcon: (path: string) => void;
  /** Lines up the icons on screen in one saved change. Returns where they were and went, or null when it was not saved. */
  tidyDesktopIcons: (bounds: OsViewDesktopBounds, shownPaths: ReadonlySet<string>) => Promise<TidiedDesktopIcons | null>;
  /** Undoes a tidy for the icons still where it put them. */
  restoreDesktopIcons: (previous: DesktopIconPlacement[], tidied: DesktopIconPlacement[]) => Promise<boolean>;
  addDesktopIcon: (path: string, bounds?: OsViewDesktopBounds) => Promise<OsViewDesktopAddResult>;
  togglePin: (path: string, aliases?: readonly string[]) => void;
  /** Persist a new section ordering. Accepts a partial update so callers
      can reorder one section without touching the other. */
  reorderDockSection: (
    section: "userApps" | "systemApps",
    paths: string[],
  ) => void;
}

let desktopPersistQueue: Promise<void> = Promise.resolve();
let desktopIconMutationSequence = 0;
let desktopIconStateEpoch = 0;
let desktopIconHydrationRevision = 0;
let confirmedDesktopIcons: DesktopIconPlacement[] | undefined;
let hasConfirmedDesktopIcons = false;
let unconfirmedDesktopHydrationRevision: number | null = null;
let unconfirmedDesktopRollbackIcons: DesktopIconPlacement[] | null = null;
let deferredDesktopHydration: { icons: DesktopIconPlacement[] | undefined } | null = null;
let replayableDesktopHydrationRange: { min: number; max: number } | null = null;
let osViewConflictRetryTimer: ReturnType<typeof setTimeout> | undefined;
const pendingDesktopAdds = new Map<string, Promise<OsViewDesktopAddResult>>();

export function captureWebDesktopIconsHydrationRevision(): number {
  return desktopIconHydrationRevision;
}

export function resetWebDesktopIconsRuntime(): void {
  resetWebOsViewStateClientForTests();
  desktopIconMutationSequence += 1;
  desktopIconStateEpoch += 1;
  desktopIconHydrationRevision += 1;
  confirmedDesktopIcons = undefined;
  hasConfirmedDesktopIcons = false;
  unconfirmedDesktopHydrationRevision = null;
  unconfirmedDesktopRollbackIcons = null;
  deferredDesktopHydration = null;
  replayableDesktopHydrationRange = null;
  clearTimeout(osViewConflictRetryTimer);
  osViewConflictRetryTimer = undefined;
  pendingDesktopAdds.clear();
  useDesktopConfigStore.setState({ desktopIcons: undefined });
}

function copyDesktopIcons(icons: readonly DesktopIconPlacement[] | undefined): DesktopIconPlacement[] | undefined {
  return icons ? normalizeOsViewDesktopIcons(icons) : undefined;
}

function persistDesktopPatch(patch: Record<string, unknown>, desktopIconsMadeFrom?: DesktopIconPlacement[]): Promise<void> {
  const gatewayUrl = getGatewayUrl();
  const osViewPatch = {
    ...(Array.isArray(patch.pinnedApps) ? { pinnedApps: patch.pinnedApps as string[] } : {}),
    ...(Array.isArray(patch.desktopIcons) ? {
      desktop: { icons: patch.desktopIcons as DesktopIconPlacement[] },
    } : {}),
  };
  if (Object.keys(osViewPatch).length > 0) {
    return patchWebOsViewState(gatewayUrl, osViewPatch, desktopIconsMadeFrom);
  }
  const url = `${gatewayUrl}/api/settings/desktop`;
  const snapshot = JSON.stringify(patch);
  const write = async () => {
    if (getGatewayUrl() !== gatewayUrl) return;
    const putRes = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: snapshot,
      signal: AbortSignal.timeout(5000),
    });
    if (!putRes.ok) throw new Error(`PATCH /api/settings/desktop ${putRes.status}`);
  };
  const pending = desktopPersistQueue.then(write, write);
  desktopPersistQueue = pending.catch((error: unknown) => {
    console.warn("[desktop-config] persist queue recovered:", error instanceof Error ? error.name : typeof error);
  });
  return pending;
}

export function scheduleWebDesktopConfigConflictRetry(gatewayUrl: string): void {
  clearTimeout(osViewConflictRetryTimer);
  const epoch = desktopIconStateEpoch;
  osViewConflictRetryTimer = setTimeout(() => {
    osViewConflictRetryTimer = undefined;
    if (getGatewayUrl() !== gatewayUrl || epoch !== desktopIconStateEpoch) return;
    const state = useDesktopConfigStore.getState();
    const iconSequence = desktopIconMutationSequence;
    const icons = copyDesktopIcons(state.desktopIcons);
    void persistDesktopPatch({
      pinnedApps: [...state.pinnedApps],
      ...(icons ? { desktopIcons: icons } : {}),
    }).then(() => {
      if (epoch !== desktopIconStateEpoch
        || iconSequence !== desktopIconMutationSequence
        || !icons) return;
      confirmedDesktopIcons = copyDesktopIcons(icons);
      hasConfirmedDesktopIcons = true;
      unconfirmedDesktopHydrationRevision = null;
      unconfirmedDesktopRollbackIcons = null;
      deferredDesktopHydration = null;
      replayableDesktopHydrationRange = null;
    }).catch((error: unknown) => {
      console.warn("[desktop-config] OS-view retry failed:", error instanceof Error ? error.name : typeof error);
      if (error instanceof OsViewStateConflictExhaustedError) {
        scheduleWebDesktopConfigConflictRetry(gatewayUrl);
      }
    });
  }, OS_VIEW_CONFLICT_RETRY_MS);
}

function applyDesktopIconMutation(
  previousIcons: DesktopIconPlacement[],
  icons: DesktopIconPlacement[],
  set: (partial: Partial<DesktopConfigStore>) => void,
  rollbackOnConflictExhausted = false,
): Promise<boolean> {
  const sequence = ++desktopIconMutationSequence;
  const epoch = desktopIconStateEpoch;
  const rollbackIcons = copyDesktopIcons(previousIcons) ?? [];
  const snapshot = copyDesktopIcons(icons) ?? [];
  if (!hasConfirmedDesktopIcons && unconfirmedDesktopHydrationRevision === null) {
    unconfirmedDesktopHydrationRevision = desktopIconHydrationRevision;
    unconfirmedDesktopRollbackIcons = copyDesktopIcons(previousIcons) ?? [];
    replayableDesktopHydrationRange = null;
  }
  desktopIconHydrationRevision += 1;
  set({ desktopIcons: snapshot });
  let restoredPendingHydration = false;
  const gatewayUrl = getGatewayUrl();
  return persistDesktopPatch({ desktopIcons: snapshot }, rollbackIcons).then(() => {
    // A conflict rebases the write onto other clients' changes, so the gateway may have saved
    // more than this snapshot. With no newer local change pending, show what was saved:
    // a later Undo then starts from it instead of dropping another client's shortcut.
    const saved = getGatewayUrl() === gatewayUrl ? confirmedWebOsViewDesktopIcons(gatewayUrl) : null;
    if (saved && epoch === desktopIconStateEpoch && sequence === desktopIconMutationSequence) {
      const desktopIcons = copyDesktopIcons(saved) ?? [];
      if (JSON.stringify(desktopIcons) !== JSON.stringify(snapshot)) set({ desktopIcons });
      confirmedDesktopIcons = copyDesktopIcons(desktopIcons);
      hasConfirmedDesktopIcons = true;
      unconfirmedDesktopHydrationRevision = null;
      unconfirmedDesktopRollbackIcons = null;
      deferredDesktopHydration = null;
      replayableDesktopHydrationRange = null;
    } else if (epoch === desktopIconStateEpoch && sequence <= desktopIconMutationSequence) {
      confirmedDesktopIcons = copyDesktopIcons(snapshot);
      hasConfirmedDesktopIcons = true;
      unconfirmedDesktopHydrationRevision = null;
      unconfirmedDesktopRollbackIcons = null;
      deferredDesktopHydration = null;
      replayableDesktopHydrationRange = null;
    }
    return true;
  }).catch((error: unknown) => {
    console.warn("[desktop-config] desktopIcons persist failed:", error instanceof Error ? error.name : typeof error);
    if (error instanceof OsViewStateConflictExhaustedError && !rollbackOnConflictExhausted) {
      scheduleWebDesktopConfigConflictRetry(getGatewayUrl());
      return true;
    }
    if (epoch === desktopIconStateEpoch && sequence === desktopIconMutationSequence) {
      if (hasConfirmedDesktopIcons) {
        set({ desktopIcons: copyDesktopIcons(confirmedDesktopIcons) });
      } else if (deferredDesktopHydration !== null) {
        const desktopIcons = copyDesktopIcons(deferredDesktopHydration.icons);
        confirmedDesktopIcons = copyDesktopIcons(desktopIcons);
        hasConfirmedDesktopIcons = true;
        unconfirmedDesktopHydrationRevision = null;
        unconfirmedDesktopRollbackIcons = null;
        deferredDesktopHydration = null;
        replayableDesktopHydrationRange = null;
        desktopIconHydrationRevision += 1;
        set({ desktopIcons });
        restoredPendingHydration = true;
      } else {
        set({ desktopIcons: copyDesktopIcons(unconfirmedDesktopRollbackIcons ?? rollbackIcons) });
        if (unconfirmedDesktopHydrationRevision !== null) {
          replayableDesktopHydrationRange = {
            min: unconfirmedDesktopHydrationRevision,
            max: desktopIconHydrationRevision,
          };
          desktopIconHydrationRevision = unconfirmedDesktopHydrationRevision;
          unconfirmedDesktopHydrationRevision = null;
          unconfirmedDesktopRollbackIcons = null;
          restoredPendingHydration = true;
        }
      }
    }
    return false;
  }).finally(() => {
    if (epoch === desktopIconStateEpoch && !restoredPendingHydration) desktopIconHydrationRevision += 1;
  });
}

export const useDesktopConfigStore = create<DesktopConfigStore>((set, get) => ({
  dock: { position: "left", size: 44, iconSize: 30, autoHide: false },
  pinnedApps: [...DEFAULT_PINNED_APPS],
  dockOrder: undefined,
  desktopIcons: undefined,
  setDock: (dock) => set({ dock }),
  setPinnedApps: (pinnedApps) => set({ pinnedApps }),
  setDockOrder: (dockOrder) => set({ dockOrder }),
  primeDesktopIcons: (icons) => {
    if (get().desktopIcons !== undefined) return;
    set({ desktopIcons: copyDesktopIcons(icons) });
  },
  setDesktopIcons: (desktopIcons, expectedHydrationRevision) => {
    if (expectedHydrationRevision !== undefined) {
      const replayable = replayableDesktopHydrationRange !== null
        && expectedHydrationRevision >= replayableDesktopHydrationRange.min
        && expectedHydrationRevision <= replayableDesktopHydrationRange.max;
      if (!replayable
        && !hasConfirmedDesktopIcons
        && unconfirmedDesktopHydrationRevision !== null
        && expectedHydrationRevision >= unconfirmedDesktopHydrationRevision
        && expectedHydrationRevision <= desktopIconHydrationRevision) {
        deferredDesktopHydration = { icons: copyDesktopIcons(desktopIcons) };
        return;
      }
      if (!replayable && expectedHydrationRevision !== desktopIconHydrationRevision) return;
    }
    desktopIconMutationSequence += 1;
    desktopIconStateEpoch += 1;
    desktopIconHydrationRevision += 1;
    confirmedDesktopIcons = copyDesktopIcons(desktopIcons);
    hasConfirmedDesktopIcons = true;
    unconfirmedDesktopHydrationRevision = null;
    unconfirmedDesktopRollbackIcons = null;
    deferredDesktopHydration = null;
    replayableDesktopHydrationRange = null;
    set({ desktopIcons: copyDesktopIcons(desktopIcons) });
  },
  moveDesktopIcon: (path, x, y) => {
    const current = get().desktopIcons ?? [];
    const next = current.map((icon) => icon.path === path ? {
      ...icon,
      x: Math.max(0, Math.min(MAX_DESKTOP_COORDINATE, Math.round(x))),
      y: Math.max(0, Math.min(MAX_DESKTOP_COORDINATE, Math.round(y))),
    } : icon);
    applyDesktopIconMutation(current, next, set);
  },
  tidyDesktopIcons: async (bounds, shownPaths) => {
    const current = get().desktopIcons ?? [];
    const next = tidyShownOsViewDesktopIcons(current, shownPaths, bounds);
    // Copied before the save, so a move made meanwhile is not taken for a tidied position.
    const result = { previous: current.map((icon) => ({ ...icon })), tidied: next.map((icon) => ({ ...icon })) };
    return await applyDesktopIconMutation(current, next, set, true) ? result : null;
  },
  restoreDesktopIcons: async (previous, tidied) => {
    const current = get().desktopIcons ?? [];
    return await applyDesktopIconMutation(current, restoreTidiedOsViewDesktopIcons(current, previous, tidied), set, true);
  },
  removeDesktopIcon: (path) => {
    const current = get().desktopIcons ?? [];
    const next = current.filter((icon) => icon.path !== path);
    applyDesktopIconMutation(current, next, set);
  },
  addDesktopIcon: (path, bounds = { width: 1280, height: 640 }) => {
    if (!path || path.length > 2048) return Promise.resolve("failed");
    const pending = pendingDesktopAdds.get(path);
    if (pending) return pending;
    if (pendingDesktopAdds.size >= MAX_DESKTOP_ICONS) return Promise.resolve("failed");
    const operation = (async (): Promise<OsViewDesktopAddResult> => {
      const current = get().desktopIcons ?? [];
      if (current.some((icon) => icon.path === path)) return "already-present";
      if (current.length >= MAX_DESKTOP_ICONS) return "desktop-full";
      const slot = findOpenOsViewDesktopSlot(current, bounds);
      if (!slot) return "desktop-full";
      const next = [...current, { path, ...slot }];
      return await applyDesktopIconMutation(current, next, set, true) ? "added" : "failed";
    })();
    pendingDesktopAdds.set(path, operation);
    void operation.then(
      () => {
        if (pendingDesktopAdds.get(path) === operation) pendingDesktopAdds.delete(path);
      },
      () => {
        if (pendingDesktopAdds.get(path) === operation) pendingDesktopAdds.delete(path);
      },
    );
    return operation;
  },
  togglePin: (path, aliases = [path]) => {
    // Per-action lookup is capped by the persisted pin contract and discarded after this mutation.
    const references = new Set(aliases.slice(0, MAX_PIN_REFERENCES));
    const current = get().pinnedApps ?? [];
    const next = current.some((pin) => references.has(pin))
      ? current.filter((pin) => !references.has(pin))
      : [...current, path];
    set({ pinnedApps: next });
    persistDesktopPatch({ pinnedApps: next }).catch((err) => {
      console.warn("[desktop-config] togglePin persist failed:", err instanceof Error ? err.message : String(err));
      if (err instanceof OsViewStateConflictExhaustedError) {
        scheduleWebDesktopConfigConflictRetry(getGatewayUrl());
      }
    });
  },
  reorderDockSection: (section, paths) => {
    const current = get().dockOrder ?? {};
    const next: DockOrder = { ...current, [section]: paths };
    set({ dockOrder: next });
    persistDesktopPatch({ dockOrder: next }).catch((err) => {
      console.warn("[desktop-config] reorderDockSection persist failed:", err instanceof Error ? err.message : String(err));
    });
  },
}));
