import { deriveStoreIntegrationStates, type StoreConnection, type StoreInstalledApp } from "@matrix-os/contracts/store";

export type InstalledSort = "last-opened" | "name";
export interface IntegrationSummary { label: string; tone: "ok" | "warn" | "neutral" }

function joinNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.length} integrations`;
}

/**
 * Figma 79.11 Integrations column: one chip per app. A revoked grant or a missing required
 * connection is a warning (the app runs limited); without an inventory nothing is claimed.
 */
export function installedIntegrationSummary(app: StoreInstalledApp, inventory: readonly StoreConnection[] | null | undefined): IntegrationSummary {
  if (app.worksWith.length === 0) return { label: "None needed", tone: "neutral" };
  const notGranted = app.worksWith.filter(service => app.integrationGrants?.some(grant => grant.id === service.id && !grant.granted));
  if (notGranted.length > 0) return { label: `${joinNames(notGranted.map(s => s.name))} not granted`, tone: "warn" };
  if (!inventory) return { label: `${app.worksWith.length} integration${app.worksWith.length === 1 ? "" : "s"}`, tone: "neutral" };
  const states = deriveStoreIntegrationStates(app.worksWith, inventory);
  const missing = app.worksWith.filter((_, i) => states[i]?.state !== "connected");
  const required = missing.filter(service => !service.optional);
  if (required.length > 0) return { label: `${joinNames(required.map(s => s.name))} missing`, tone: "warn" };
  if (missing.length > 0) return { label: `${joinNames(missing.map(s => s.name))} optional`, tone: "neutral" };
  return { label: "All connected", tone: "ok" };
}

const byName = (a: StoreInstalledApp, b: StoreInstalledApp) => a.name.localeCompare(b.name);

/** Most recently opened first; never opened or not reported go last, by name. */
export function sortInstalledApps(apps: readonly StoreInstalledApp[], sort: InstalledSort): StoreInstalledApp[] {
  if (sort === "name") return [...apps].sort(byName);
  const opened = (app: StoreInstalledApp) => (app.lastOpenedAt ? Date.parse(app.lastOpenedAt) : Number.NEGATIVE_INFINITY);
  return [...apps].sort((a, b) => opened(b) - opened(a) || byName(a, b));
}

/** "Just now", "Today", a weekday within the week, else "Dec 1". null = never opened; undefined = not reported. */
export function lastOpenedLabel(at: string | null | undefined, now = Date.now()): string {
  if (at === undefined) return "—";
  if (at === null) return "Not opened yet";
  const then = new Date(at);
  const elapsed = now - then.getTime();
  if (elapsed < 15 * 60_000) return "Just now";
  if (new Date(now).toDateString() === then.toDateString()) return "Today";
  if (elapsed < 6 * 86_400_000) return then.toLocaleDateString("en-US", { weekday: "short" });
  return then.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
