import { randomUUID } from "node:crypto";
import { StoreError, type StoreInstallPlan, type StoreListingView } from "@matrix-os/contracts/store";
import { StoreCatalogCache } from "./catalog-cache.js";

export const PLAN_TTL_MS = 10 * 60_000;
export const PLAN_CACHE_MAX = 32;

export interface StoredPlan { plan: StoreInstallPlan; listing: StoreListingView }

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * Install plans (R-IN-1): every dialog comes from a fresh plan for this computer. Plans are held in a
 * bounded LRU (32, 10 min); a start must name the live plan id and revision or it is a conflict.
 */
export function createStoreInstallPlans(options: {
  computer: () => { name: string; version: string };
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const cache = new StoreCatalogCache<StoredPlan>(PLAN_CACHE_MAX, PLAN_TTL_MS, now);
  return {
    create(listing: StoreListingView, minMatrixVersion: string | null = null, org: StoreInstallPlan["org"] = null): StoreInstallPlan {
      const computer = options.computer();
      const incompatible = minMatrixVersion && computer.version !== "unknown" && compareVersions(computer.version, minMatrixVersion) < 0
        ? { minVersion: minMatrixVersion, currentVersion: computer.version }
        : null;
      const plan: StoreInstallPlan = {
        planId: randomUUID(),
        planRevision: 1,
        listingId: listing.id,
        slug: listing.slug,
        name: listing.name,
        version: listing.version,
        computer,
        integrations: listing.worksWith,
        permissions: listing.worksWith.filter(s => s.actions.length > 0).map(s => ({ service: s.id, serviceName: s.name, actions: s.actions })),
        firstParty: listing.firstParty,
        alreadyInstalled: listing.installed,
        org,
        incompatible,
        expiresAt: new Date(now() + PLAN_TTL_MS).toISOString(),
      };
      cache.set(plan.planId, { plan, listing });
      return plan;
    },
    /** The plan a start names, or a typed error: expired/unknown plans and stale revisions are conflicts. */
    take(planId: string, planRevision: number): StoredPlan {
      const stored = cache.get(planId);
      if (!stored || !stored.fresh) throw new StoreError("conflict");
      if (stored.value.plan.planRevision !== planRevision) throw new StoreError("conflict");
      if (stored.value.plan.incompatible) throw new StoreError("incompatible");
      // R-OR-5: an org member's broad install waits for the admin; the plan is resumed after approval.
      if (stored.value.plan.org?.decision === "approval_required") throw new StoreError("approval_required");
      return stored.value;
    },
  };
}

export type StoreInstallPlans = ReturnType<typeof createStoreInstallPlans>;
