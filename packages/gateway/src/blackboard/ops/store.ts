/**
 * `store.search`, `store.get`, `store.install` and `apps.permissions` (spec
 * 2797 → Operations to add). The store is the app gallery in `app-gallery/`;
 * installing goes through its bounded install path and needs the risky
 * `apps.write` scope. Permissions come from the app's manifest and the
 * owner's capability policy in `app-capabilities/policy.ts`.
 */
import { join } from "node:path";
import { APP_OS_SCOPE_NAMES, type AppOsInput } from "@matrix-os/contracts/app-os";
import type { GalleryAppListing } from "@matrix-os/contracts/app-gallery";
import { readAppCapabilityAccess } from "../../app-capabilities/policy.js";
import type { AppGalleryService } from "../../app-gallery/service.js";
import { GalleryError } from "../../app-gallery/pinned-directory.js";
import { loadManifest } from "../../app-runtime/manifest-loader.js";
import { OpError, type CallHandler } from "./types.js";

export type StorePort = Pick<AppGalleryService, "list" | "install">;

export interface AppPermissions {
  runsOn: string;
  scopes: string[];
  data: string[];
  integrations: string[];
}
export interface AppPermissionsPort {
  read(slug: string): Promise<AppPermissions | null>;
}

const SCOPES = new Set<string>(APP_OS_SCOPE_NAMES);
const TABLE = /^[a-z_][a-z0-9_]{0,62}$/;

function tablesOf(storage: unknown): string[] {
  if (typeof storage !== "object" || storage === null || !("tables" in storage)) return [];
  const tables = (storage as { tables: unknown }).tables;
  if (typeof tables !== "object" || tables === null) return [];
  return Object.keys(tables).filter((name) => TABLE.test(name)).slice(0, 64);
}

export function appPermissionsFromHome(homePath: string): AppPermissionsPort {
  return {
    async read(slug) {
      const loaded = await loadManifest(join(homePath, "apps"), slug);
      if (!loaded.ok) {
        if (loaded.error.code === "not_found") return null;
        throw loaded.error;
      }
      const access = await readAppCapabilityAccess(homePath, slug);
      const integrations = access?.kind === "trusted-default" ? ["all"] : Object.keys(access?.grant.services ?? {});
      return {
        runsOn: loaded.manifest.runtime,
        scopes: [...new Set(loaded.manifest.permissions.filter((scope) => SCOPES.has(scope)))],
        data: tablesOf(loaded.manifest.storage),
        integrations: integrations.slice(0, 100),
      };
    },
  };
}

function listing(app: GalleryAppListing) {
  const { id, name, collection, category, description, tagline, installed } = app;
  return { id, name, collection, category, description, tagline, installed };
}

function galleryFailure(error: unknown): never {
  if (error instanceof GalleryError) {
    if (error.status === 404) throw new OpError("not_found");
    if (error.status === 409) throw new OpError("conflict");
    if (error.status === 400) throw new OpError("invalid_request");
  }
  throw error;
}

export function storeOperations(store: StorePort | undefined, permissions: AppPermissionsPort | undefined): Record<string, CallHandler> {
  const gallery = (): StorePort => {
    if (!store) throw new OpError("unavailable");
    return store;
  };
  return {
    "store.search": {
      kind: "call",
      run: async (input: AppOsInput<"store.search">) => {
        const query = input.query?.toLowerCase() ?? "";
        return (await gallery().list())
          .filter((app) => !input.collection || app.collection === input.collection)
          .filter((app) => !query || `${app.name} ${app.category} ${app.description} ${app.tagline}`.toLowerCase().includes(query))
          .slice(0, input.limit ?? 100)
          .map(listing);
      },
    },
    "store.get": {
      kind: "call",
      run: async (input: AppOsInput<"store.get">) => {
        const found = (await gallery().list()).find((app) => app.id === input.id);
        if (!found) throw new OpError("not_found");
        return listing(found);
      },
    },
    "store.install": {
      kind: "call",
      run: async (input: AppOsInput<"store.install">) => {
        try {
          const installed = await gallery().install(input.id);
          return { installId: installed.slug, status: installed.status };
        } catch (error) {
          return galleryFailure(error);
        }
      },
    },
    "apps.permissions": {
      kind: "call",
      run: async (input: AppOsInput<"apps.permissions">) => {
        if (!permissions) throw new OpError("unavailable");
        const found = await permissions.read(input.slug);
        if (!found) throw new OpError("not_found");
        return found;
      },
    },
  };
}
