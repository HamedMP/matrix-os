import { randomUUID } from "@matrix-os/ui/random-uuid";
import {
  LegacyDesktopImportSchema,
  OsViewStateResponseSchema,
  createDefaultOsViewDocument,
  mergeOsViewStatePatch,
  rebaseOsViewStatePatch,
  type OsViewDesktopIcon,
  type OsViewStatePatch,
  type OsViewStateResponse,
  type OsViewMode,
  type LegacyDesktopImport,
} from "@matrix-os/contracts";
import type { LayoutWindow } from "@/hooks/useWindowManager";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CONFLICT_REBASE_ATTEMPTS = 3;

let cached: { gatewayUrl: string; state: OsViewStateResponse } | null = null;
let mutationQueue: Promise<void> = Promise.resolve();

export class OsViewStateConflictExhaustedError extends Error {
  constructor() {
    super("OS-view state conflicted repeatedly");
    this.name = "OsViewStateConflictExhaustedError";
  }
}

function mutationId(): string {
  return `osvm_${randomUUID().replaceAll("-", "")}`;
}

async function requestState(gatewayUrl: string, signal?: AbortSignal): Promise<OsViewStateResponse> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch(`${gatewayUrl}/api/os-view-state`, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`GET /api/os-view-state ${response.status}`);
  return OsViewStateResponseSchema.parse(await response.json());
}

export async function loadWebOsViewState(
  gatewayUrl: string,
  signal?: AbortSignal,
): Promise<OsViewStateResponse> {
  const state = await requestState(gatewayUrl, signal);
  cached = { gatewayUrl, state };
  return state;
}

export async function importWebLegacyDesktopConfig(
  gatewayUrl: string,
  input: LegacyDesktopImport,
  signal?: AbortSignal,
): Promise<OsViewStateResponse> {
  const legacy = LegacyDesktopImportSchema.parse(input);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch(`${gatewayUrl}/api/os-view-state/import-legacy-desktop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify(legacy),
  });
  if (response.ok) {
    const state = OsViewStateResponseSchema.parse(await response.json());
    cached = { gatewayUrl, state };
    return state;
  }
  if (response.status !== 404 && response.status !== 405) {
    throw new Error(`POST /api/os-view-state/import-legacy-desktop ${response.status}`);
  }

  // Rolling compatibility for a new shell briefly connected to an older
  // gateway. Preserve absent legacy icons rather than reproducing the old
  // undefined -> [] migration bug.
  let state = await requestState(gatewayUrl, signal);
  cached = { gatewayUrl, state };
  if (state.revision === 1 && Object.keys(legacy).length > 0) {
    await patchWebOsViewState(gatewayUrl, {
      ...(legacy.pinnedApps !== undefined ? { pinnedApps: legacy.pinnedApps } : {}),
      ...(legacy.desktopIcons !== undefined ? { desktop: { icons: legacy.desktopIcons } } : {}),
    });
    state = await requestState(gatewayUrl, signal);
    cached = { gatewayUrl, state };
  }
  return state;
}

async function sendPatch(
  gatewayUrl: string,
  state: OsViewStateResponse,
  patch: OsViewStatePatch,
  id: string,
): Promise<{ conflict: boolean; state?: OsViewStateResponse }> {
  const response = await fetch(`${gatewayUrl}/api/os-view-state`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({ baseRevision: state.revision, mutationId: id, patch }),
  });
  if (response.status === 409) return { conflict: true };
  if (!response.ok) throw new Error(`PATCH /api/os-view-state ${response.status}`);
  const parsed = typeof response.json === "function"
    ? OsViewStateResponseSchema.safeParse(await response.json())
    : null;
  return {
    conflict: false,
    state: parsed?.success ? parsed.data : {
      revision: state.revision + 1,
      document: mergeOsViewStatePatch(state.document, patch),
      updatedAt: new Date().toISOString(),
    },
  };
}

export function patchWebOsViewState(
  gatewayUrl: string,
  patch: OsViewStatePatch,
  /** The desktop icons `patch.desktop.icons` was made from. Only the change from them is saved,
   *  so icons another client saved meanwhile survive even when the write meets no conflict. */
  desktopIconsMadeFrom?: OsViewDesktopIcon[],
): Promise<void> {
  const id = mutationId();
  const write = async () => {
    const known = cached?.gatewayUrl === gatewayUrl;
    let base = known && cached ? cached.state : {
      revision: 1,
      document: createDefaultOsViewDocument(),
      updatedAt: new Date(0).toISOString(),
    };
    let pendingPatch = known && desktopIconsMadeFrom && patch.desktop?.icons
      ? rebaseOsViewStatePatch(
        { ...base.document, desktop: { ...base.document.desktop, icons: desktopIconsMadeFrom } },
        base.document,
        patch,
      )
      : patch;
    let conflictRebaseAttempts = 0;
    while (true) {
      const result = await sendPatch(gatewayUrl, base, pendingPatch, id);
      if (result.state) {
        cached = { gatewayUrl, state: result.state };
        return;
      }
      if (conflictRebaseAttempts >= MAX_CONFLICT_REBASE_ATTEMPTS) {
        throw new OsViewStateConflictExhaustedError();
      }
      conflictRebaseAttempts += 1;
      const conflictedBase = base;
      base = await requestState(gatewayUrl);
      cached = { gatewayUrl, state: base };
      pendingPatch = rebaseOsViewStatePatch(
        conflictedBase.document,
        base.document,
        pendingPatch,
      );
    }
  };
  const pending = mutationQueue.then(write, write);
  mutationQueue = pending.catch((error: unknown) => {
    console.warn("[os-view-state] mutation queue recovered:", error instanceof Error ? error.name : "UnknownError");
  });
  return pending;
}

/** The desktop icons the gateway last confirmed for this computer, or null when none are known. */
export function confirmedWebOsViewDesktopIcons(gatewayUrl: string): OsViewStateResponse["document"]["desktop"]["icons"] | null {
  return cached?.gatewayUrl === gatewayUrl ? cached.state.document.desktop.icons.map((icon) => ({ ...icon })) : null;
}

export function resetWebOsViewStateClientForTests(): void {
  cached = null;
  mutationQueue = Promise.resolve();
}

export function layoutWindowsFromOsViewState(
  state: OsViewStateResponse,
  mode: OsViewMode,
): LayoutWindow[] {
  const selectedGeometry = mode === "canvas"
    ? state.document.canvas.windows
    : state.document.desktop.windows;
  const counterpartGeometry = mode === "canvas"
    ? state.document.desktop.windows
    : state.document.canvas.windows;
  const selectedByPath = new Map(selectedGeometry.map((window) => [window.path, window]));
  const counterpartByPath = new Map(counterpartGeometry.map((window) => [window.path, window]));
  const { panX, panY, zoom } = state.document.canvas.transform;
  return state.document.apps.flatMap((app) => {
    // App state is shared, while geometry is presentation-specific. A newly
    // selected presentation may not have written geometry yet, so seed it from
    // the other presentation instead of hiding an app that is durably open.
    const selectedBounds = selectedByPath.get(app.path);
    const counterpartBounds = counterpartByPath.get(app.path);
    const bounds = selectedBounds ?? (counterpartBounds
      ? mode === "canvas"
        ? {
            ...counterpartBounds,
            x: counterpartBounds.x / zoom - panX,
            y: counterpartBounds.y / zoom - panY,
            width: counterpartBounds.width / zoom,
            height: counterpartBounds.height / zoom,
          }
        : {
            ...counterpartBounds,
            x: (counterpartBounds.x + panX) * zoom,
            y: (counterpartBounds.y + panY) * zoom,
            width: counterpartBounds.width * zoom,
            height: counterpartBounds.height * zoom,
          }
      : undefined);
    if (!bounds) return [];
    return [{ ...bounds, title: app.title, state: app.state }];
  });
}

export async function loadWebOsViewPresentation(
  gatewayUrl: string,
  mode: OsViewMode,
  signal?: AbortSignal,
): Promise<{
  windows: LayoutWindow[];
  transform: OsViewStateResponse["document"]["canvas"]["transform"];
} | null> {
  try {
    const state = await loadWebOsViewState(gatewayUrl, signal);
    if (state.document.apps.length === 0) return null;
    return {
      windows: layoutWindowsFromOsViewState(state, mode),
      transform: state.document.canvas.transform,
    };
  } catch (error: unknown) {
    if (!signal?.aborted) {
      console.warn("[os-view-state] Web layout load failed:", error instanceof Error ? error.name : "UnknownError");
    }
    return null;
  }
}
