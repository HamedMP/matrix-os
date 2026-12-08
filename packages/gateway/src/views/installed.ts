import { join } from "node:path";
import { APP_OS_SCOPES, type AppOsScope } from "@matrix-os/contracts/app-os";
import {
  MAX_VIEW_CONTRIBUTIONS, ViewContributionSchema, ViewSummarySchema, type ViewList,
} from "@matrix-os/contracts/view-registry";
import { listUniqueAppManifests } from "../app-runtime/app-index.js";
import type { InstalledViewSummary } from "./registry.js";

const MAX_APPS_SCANNED = 200;

/**
 * Sandboxed views from installed apps' `contributes.views` (spec 2773 V3, V5):
 * id `view:<appSlug>.<viewId>`, permissions from the app's App OS scopes.
 * A malformed entry is excluded with a reason; the app and its other views stay.
 */
export async function listInstalledViews(homePath: string): Promise<{ items: InstalledViewSummary[]; excluded: ViewList["excluded"] }> {
  const items: InstalledViewSummary[] = [];
  const excluded: ViewList["excluded"] = [];
  const apps = (await listUniqueAppManifests(join(homePath, "apps"))).slice(0, MAX_APPS_SCANNED);
  for (const app of apps) {
    const raw = (app.manifest as { contributes?: unknown }).contributes;
    if (raw === undefined) continue;
    const views = raw && typeof raw === "object" ? (raw as { views?: unknown }).views : undefined;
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
        id: `view:${app.slug.slice(0, 32)}.${contribution.data.id}`,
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
