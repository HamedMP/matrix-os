import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { APP_OS_SCOPES, type AppOsScope } from "@matrix-os/contracts/app-os";
import {
  MAX_VIEW_CONTRIBUTIONS, ViewContributionSchema, ViewSummarySchema, type ViewList, type ViewId,
} from "@matrix-os/contracts/view-registry";
import { listUniqueAppManifests } from "../app-runtime/app-index.js";
import type { AppManifest } from "../app-runtime/manifest-schema.js";
import type { InstalledViewSummary } from "./registry.js";

const MAX_APPS_SCANNED = 200;

export function installedViewId(slug: string, contribution: string): ViewId {
  return `view:${slug}.${contribution}`;
}

function rawViewContributions(contributes: unknown): unknown {
  return contributes && typeof contributes === "object" ? (contributes as { views?: unknown }).views : undefined;
}

export function contributedViewIds(slug: string, contributes: unknown): ViewId[] {
  const views = rawViewContributions(contributes);
  if (!Array.isArray(views)) return [];
  return views.slice(0, MAX_VIEW_CONTRIBUTIONS).flatMap((entry) => {
    const contribution = ViewContributionSchema.safeParse(entry);
    return contribution.success ? [installedViewId(slug, contribution.data.id)] : [];
  });
}

export function declaresView(manifest: AppManifest, contributionId: string): boolean {
  const views = rawViewContributions(manifest.contributes);
  return Array.isArray(views) && views.slice(0, MAX_VIEW_CONTRIBUTIONS).some((entry) => {
    const contribution = ViewContributionSchema.safeParse(entry);
    return contribution.success && contribution.data.id === contributionId;
  });
}

/**
 * Sandboxed views from installed apps' `contributes.views` (spec 2773 V3, V5):
 * id `view:<appSlug>.<viewId>`, permissions from the app's App OS scopes.
 * A malformed entry is excluded with a reason; the app and its other views stay.
 */
export async function listInstalledViews(homePath: string): Promise<{ items: InstalledViewSummary[]; excluded: ViewList["excluded"] }> {
  const items: InstalledViewSummary[] = [];
  const excluded: ViewList["excluded"] = [];
  const appsDir = join(homePath, "apps");
  const stat = await lstat(appsDir).catch((error: unknown) => {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  });
  if (!stat?.isDirectory()) return { items, excluded };
  const apps = (await listUniqueAppManifests(appsDir)).slice(0, MAX_APPS_SCANNED);
  for (const app of apps) {
    const views = rawViewContributions(app.manifest.contributes);
    if (views === undefined) continue;
    if (!Array.isArray(views)) {
      excluded.push({ app: app.slug, reason: "invalid_contribution" });
      continue;
    }
    if (views.length > MAX_VIEW_CONTRIBUTIONS) excluded.push({ app: app.slug, reason: "too_many" });
    const scopes = app.manifest.permissions.filter((scope): scope is AppOsScope => Object.hasOwn(APP_OS_SCOPES, scope));
    for (const entry of views.slice(0, MAX_VIEW_CONTRIBUTIONS)) {
      const contribution = ViewContributionSchema.safeParse(entry);
      if (!contribution.success) {
        excluded.push({ app: app.slug, reason: "invalid_contribution" });
        continue;
      }
      const summary = ViewSummarySchema.safeParse({
        id: installedViewId(app.slug, contribution.data.id),
        title: contribution.data.title,
        description: contribution.data.description ?? app.manifest.description?.slice(0, 120) ?? contribution.data.title,
        icon: contribution.data.icon ?? "app",
        tier: "sandboxed",
        publisher: (app.manifest.author ?? app.slug).slice(0, 64),
        publisherVerified: false,
        version: app.manifest.version.slice(0, 32),
        enabled: true,
        isDefault: false,
        permissions: scopes.map((scope) => ({ scope, title: APP_OS_SCOPES[scope].title })),
        state: "ready",
        skin: contribution.data.skin === true,
      });
      if (summary.success) items.push({ ...summary.data, app: app.slug });
      else excluded.push({ app: app.slug, reason: "invalid_contribution" });
    }
  }
  return { items, excluded };
}
