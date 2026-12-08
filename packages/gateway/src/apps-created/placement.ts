import { randomUUID } from "node:crypto";
import {
  canonicalOsViewCatalogPath,
  findOpenOsViewDesktopSlot,
  type OsViewDesktopBounds,
  type OsViewStateWithExtrasResponse,
  type PatchOsViewStateWithExtrasRequest,
} from "@matrix-os/contracts";
import type { AppEntry } from "../apps.js";
import { OsViewStateConflictError } from "../os-view-state/repository.js";

const DEFAULT_BOUNDS: OsViewDesktopBounds = { width: 1280, height: 640 };
const MAX_CONFLICT_ATTEMPTS = 3;

/** `disabled`: WS-9 is off for this owner (feature gate), so no icon was placed. */
export type NewAppPlacementResult = "added" | "already-present" | "desktop-full" | "not-found" | "failed" | "disabled";

export interface NewAppPlacementRepository {
  getOrCreateWithExtras(ownerId: string): Promise<OsViewStateWithExtrasResponse>;
  patchWithExtras(ownerId: string, request: PatchOsViewStateWithExtrasRequest): Promise<OsViewStateWithExtrasResponse>;
}

/**
 * `desktop.icons.placeNew({ path, badge: "new" })` (spec 2787 D-9): gives a new
 * app an icon in the first free slot and records `iconMeta.addedAt` + the badge
 * in the same revision-checked write. An app that already has a placement or an
 * `addedAt` record (placed before, maybe undone) is never placed again, so a
 * repeated event or a gateway restart cannot duplicate it.
 */
export function createNewAppPlacer(deps: {
  repository: NewAppPlacementRepository;
  ownerId: string;
  listCatalog: () => Promise<AppEntry[]>;
  onChanged?: (state: OsViewStateWithExtrasResponse) => void;
  now?: () => Date;
  bounds?: OsViewDesktopBounds;
}) {
  const now = deps.now ?? (() => new Date());

  async function resolvePath(slug: string): Promise<string | null> {
    const app = (await deps.listCatalog()).find((entry) => entry.slug === slug);
    return app ? canonicalOsViewCatalogPath(app) : null;
  }

  async function placeNew(slug: string): Promise<NewAppPlacementResult> {
    try {
      const path = await resolvePath(slug);
      if (!path) return "not-found";
      const mutationId = `osvm_${randomUUID().replaceAll("-", "")}`;
      for (let attempt = 0; attempt <= MAX_CONFLICT_ATTEMPTS; attempt += 1) {
        const current = await deps.repository.getOrCreateWithExtras(deps.ownerId);
        const icons = current.document.desktop.icons;
        const inFolder = current.desktopExtras.folders.some((folder) => folder.items.includes(path));
        if (icons.some((icon) => icon.path === path) || inFolder || current.desktopExtras.iconMeta[path]) return "already-present";
        const taken = [...icons, ...current.desktopExtras.folders.map((folder) => ({ x: folder.x, y: folder.y }))];
        const slot = findOpenOsViewDesktopSlot(taken, deps.bounds ?? DEFAULT_BOUNDS);
        if (!slot) return "desktop-full";
        try {
          const updated = await deps.repository.patchWithExtras(deps.ownerId, {
            baseRevision: current.revision,
            mutationId,
            patch: {
              desktop: { icons: [...icons, { path, ...slot }] },
              desktopExtras: { iconMeta: { [path]: { addedAt: now().toISOString(), badge: "new" } } },
            },
          });
          try {
            deps.onChanged?.(updated);
          } catch (error: unknown) {
            console.warn("[apps-created] Change notification failed:", error instanceof Error ? error.name : "UnknownError");
          }
          return "added";
        } catch (error: unknown) {
          if (!(error instanceof OsViewStateConflictError) || attempt === MAX_CONFLICT_ATTEMPTS) throw error;
        }
      }
      return "failed";
    } catch (error: unknown) {
      console.error("[apps-created] New app placement failed:", error instanceof Error ? error.name : "UnknownError");
      return "failed";
    }
  }

  return { placeNew };
}
