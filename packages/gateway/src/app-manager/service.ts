/**
 * Settings > Apps owner operations over the app catalog (spec 2712, layer 1).
 * Hide/archive state lives in owner Postgres, not in app manifests.
 */
import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CollaborativeAppShare } from "@matrix-os/contracts";
import { listApps, type AppEntry } from "../apps.js";
import { normalizeAppStorageSlug } from "../app-db-types.js";
import { invalidateAppIndexCache } from "../app-runtime/app-index.js";
import { resolveWithinHome } from "../path-security.js";
import {
  AppCatalogStateError,
  type AppActivityRangeDays,
  type AppCatalogState,
  type AppCatalogStateRepository,
  type OwnerOpenActivity,
} from "./catalog-state-repository.js";

const BIRTHTIME_BATCH = 16;

export type AppCatalogInclude = { hidden: boolean; archived: boolean };
export type AppManagerAction = { type: "hide" } | { type: "show" } | { type: "archive" } | { type: "restore" };
export type AppCatalogChange = "hidden" | "shown" | "archived" | "restored" | "deleted";

/** A share that could not be confirmed stopped; the owner can Retry the archive. */
export interface StillSharedEntry {
  kind: "organization";
  organizationId: string | null;
  reason: "stop_failed" | "unavailable";
}

/** The collaborative app share service's owner read/stop surface. */
export interface AppSharePort {
  get(ownerId: string, appId: string): Promise<CollaborativeAppShare | null>;
  stop(ownerId: string, appId: string, input: {
    clientRequestId: string;
    expectedShareRevision: string;
    expectedBindingRevision: string;
  }): Promise<CollaborativeAppShare>;
}

/** `none`: sharing is not configured, so no share can exist. `unavailable`: it is, but cannot be reached. */
export type AppShareAccess =
  | { kind: "none" }
  | { kind: "unavailable" }
  | { kind: "ready"; service: AppSharePort };

export interface ManagedAppState {
  slug: string;
  name: string;
  icon?: string;
  iconUrl?: string;
  category?: string;
  createdAt: string;
  hidden: boolean;
  archivedAt: string | null;
}

export interface ManagedAppWithActivity extends ManagedAppState {
  /** Per-source sections; only the owner's own opens are known to this gateway. */
  activity: { owner: OwnerOpenActivity };
}

export interface AppManagerListResponse {
  range: { days: AppActivityRangeDays; from: string; to: string };
  apps: ManagedAppWithActivity[];
}

export interface AppManagerActionResult {
  app: ManagedAppState;
  stillShared: StillSharedEntry[];
}

export class AppManagerError extends Error {
  constructor(
    readonly code: "not_found" | "not_archived" | "still_shared",
    readonly stillShared: StillSharedEntry[] = [],
  ) {
    super("App management request failed");
    this.name = "AppManagerError";
  }
}

interface ManagedApp {
  entry: AppEntry;
  slug: string;
  storageSlug: string;
  relativePath: string;
}

export interface AppManagerServiceOptions {
  homePath: string;
  repository: AppCatalogStateRepository;
  shares: () => AppShareAccess;
  listCatalog?: () => Promise<AppEntry[]>;
  onCatalogChanged?: (event: { slug: string; change: AppCatalogChange }) => void;
  onDeleted?: (storageSlug: string) => void;
}

function managed(entry: AppEntry): ManagedApp | null {
  if (!entry.slug || !entry.file.endsWith("/index.html")) return null;
  const relativePath = entry.file.slice(0, -"/index.html".length);
  return { entry, slug: entry.slug, relativePath, storageSlug: normalizeAppStorageSlug(relativePath) };
}

function emptyActivity(): OwnerOpenActivity {
  return { opens: 0, lastOpenedDay: null, series: [] };
}

function logFailure(context: string, error: unknown): void {
  console.warn(`[app-manager] ${context}`, error instanceof Error ? error.name : "UnknownError");
}

export class AppManagerService {
  private readonly listCatalog: () => Promise<AppEntry[]>;

  constructor(private readonly options: AppManagerServiceOptions) {
    this.listCatalog = options.listCatalog ?? (() => listApps(options.homePath, { includeInactiveDesigns: true }));
  }

  /**
   * Launcher/dock catalog filter. Archived apps need `include.archived`;
   * hidden apps need `include.hidden`. Apps without a manifest slug are never
   * managed. On a state failure the catalog is returned unfiltered: hiding is
   * presentation, not access control, and the launcher must stay usable.
   */
  async filterCatalog(apps: AppEntry[], include: AppCatalogInclude): Promise<AppEntry[]> {
    let states: Map<string, AppCatalogState>;
    try {
      states = await this.syncStates(apps.flatMap((entry) => managed(entry) ?? []));
    } catch (error: unknown) {
      logFailure("catalog state unavailable; listing every app", error);
      return apps;
    }
    return apps.filter((entry) => {
      const state = entry.slug ? states.get(entry.slug) : undefined;
      if (!state) return true;
      if (state.archivedAt !== null) return include.archived;
      return !state.hidden || include.hidden;
    });
  }

  async list(days: AppActivityRangeDays): Promise<AppManagerListResponse> {
    const apps = (await this.listCatalog()).flatMap((entry) => managed(entry) ?? []);
    const states = await this.syncStates(apps);
    const activity = await this.options.repository.ownerActivity(days);
    return {
      range: activity.range,
      apps: apps.flatMap((app) => {
        const state = states.get(app.slug);
        if (!state) return [];
        return [{ ...this.project(app, state), activity: { owner: activity.byApp.get(app.slug) ?? emptyActivity() } }];
      }),
    };
  }

  async apply(ownerId: string, slug: string, action: AppManagerAction): Promise<AppManagerActionResult> {
    const app = await this.require(slug);
    await this.syncStates([app]);
    const repository = this.options.repository;
    let state: AppCatalogState | null;
    let stillShared: StillSharedEntry[] = [];
    let change: AppCatalogChange;
    switch (action.type) {
      case "hide": state = await repository.setHidden(slug, true); change = "hidden"; break;
      case "show": state = await repository.setHidden(slug, false); change = "shown"; break;
      case "restore": state = await repository.restore(slug); change = "restored"; break;
      case "archive":
        // Archive commits first; shares are stopped after, and any that remain are reported.
        state = await repository.markArchived(slug);
        change = "archived";
        if (state) stillShared = await this.stopShares(ownerId, app);
        break;
    }
    if (!state) throw new AppManagerError("not_found");
    // `archived` is also the hook for clients to uninstall desktop copies (ENG-603, layer 4).
    this.options.onCatalogChanged?.({ slug, change });
    return { app: this.project(app, state), stillShared };
  }

  async delete(ownerId: string, slug: string): Promise<void> {
    const app = (await this.listCatalog()).map(managed).find((candidate) => candidate?.slug === slug) ?? null;
    const state = (app ? await this.syncStates([app]) : await this.options.repository.listStates()).get(slug);
    if (!state) throw new AppManagerError("not_found");
    if (state.archivedAt === null) throw new AppManagerError("not_archived");
    if (app) {
      const stillShared = await this.stopShares(ownerId, app);
      if (stillShared.length > 0) throw new AppManagerError("still_shared", stillShared);
    }
    // A retry after a partial delete finds no files. Its storage slug is then
    // unknown, so only the slug-keyed rows are finished (see spec orphan states).
    const storageSlug = app?.storageSlug ?? null;
    try {
      await this.options.repository.deleteArchivedApp(slug, storageSlug, async () => {
        if (app) await this.removeFiles(app);
      });
    } catch (error: unknown) {
      if (error instanceof AppCatalogStateError && error.code !== "invalid") throw new AppManagerError(error.code);
      throw error;
    }
    invalidateAppIndexCache();
    if (storageSlug) this.options.onDeleted?.(storageSlug);
    this.options.onCatalogChanged?.({ slug, change: "deleted" });
  }

  private async require(slug: string): Promise<ManagedApp> {
    const app = (await this.listCatalog()).map(managed).find((candidate) => candidate?.slug === slug);
    if (!app) throw new AppManagerError("not_found");
    return app;
  }

  private async syncStates(apps: ManagedApp[]): Promise<Map<string, AppCatalogState>> {
    const repository = this.options.repository;
    const states = await repository.listStates();
    const missing = apps.filter((app) => !states.has(app.slug));
    if (missing.length === 0) return states;
    const candidates = [];
    for (let offset = 0; offset < missing.length; offset += BIRTHTIME_BATCH) {
      // eslint-disable-next-line no-await-in-loop -- bounded batches cap concurrent stats
      candidates.push(...await Promise.all(missing.slice(offset, offset + BIRTHTIME_BATCH).map(async (app) => ({
        slug: app.slug,
        storageSlug: app.storageSlug,
        manifestBirthtime: await this.manifestBirthtime(app),
      }))));
    }
    await repository.recordFirstSeen(candidates);
    return repository.listStates();
  }

  private async manifestBirthtime(app: ManagedApp): Promise<Date | null> {
    try {
      const info = await stat(join(this.options.homePath, "apps", app.relativePath, "matrix.json"));
      // Filesystems without birth time report 0; that is not a creation time.
      return info.birthtimeMs > 0 ? info.birthtime : null;
    } catch (error: unknown) {
      logFailure("manifest birthtime unavailable", error);
      return null;
    }
  }

  private async stopShares(ownerId: string, app: ManagedApp): Promise<StillSharedEntry[]> {
    const access = this.options.shares();
    if (access.kind === "none") return [];
    if (access.kind === "unavailable") return [{ kind: "organization", organizationId: null, reason: "unavailable" }];
    let share: CollaborativeAppShare | null;
    try {
      share = await access.service.get(ownerId, app.storageSlug);
    } catch (error: unknown) {
      logFailure("app share lookup failed", error);
      return [{ kind: "organization", organizationId: null, reason: "unavailable" }];
    }
    if (!share || share.state === "stopped") return [];
    try {
      const stopped = await access.service.stop(ownerId, app.storageSlug, {
        clientRequestId: randomUUID(),
        expectedShareRevision: share.shareRevision,
        expectedBindingRevision: share.bindingRevision,
      });
      if (stopped.state === "stopped") return [];
    } catch (error: unknown) {
      logFailure("app share stop failed", error);
    }
    return [{ kind: "organization", organizationId: share.organizationId, reason: "stop_failed" }];
  }

  private async removeFiles(app: ManagedApp): Promise<void> {
    const home = this.options.homePath;
    const targets = [
      resolveWithinHome(join(home, "apps"), app.relativePath),
      resolveWithinHome(join(home, "data"), app.slug),
      resolveWithinHome(join(home, "system", "icons"), `${app.slug}.png`),
    ];
    if (targets.some((target) => target === null || target === join(home, "apps"))) {
      throw new Error("App path is outside the apps directory");
    }
    for (const target of targets) {
      // eslint-disable-next-line no-await-in-loop -- the app directory goes first; a failure stops later removals
      await rm(target!, { recursive: true, force: true });
    }
  }

  private project(app: ManagedApp, state: AppCatalogState): ManagedAppState {
    return {
      slug: app.slug,
      name: app.entry.name,
      ...(app.entry.icon ? { icon: app.entry.icon } : {}),
      ...(app.entry.iconUrl ? { iconUrl: app.entry.iconUrl } : {}),
      ...(app.entry.category ? { category: app.entry.category } : {}),
      createdAt: state.firstSeenAt,
      hidden: state.hidden,
      archivedAt: state.archivedAt,
    };
  }
}
