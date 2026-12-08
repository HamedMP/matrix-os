import {
  BUILTIN_VIEW_SUMMARIES, DEFAULT_VIEW_ID, MAX_LISTED_VIEWS, ViewListSchema, type ViewList, type ViewSummary,
} from "@matrix-os/contracts/view-registry";

export interface ViewRegistrySources {
  /** View ids the owner disabled. */
  disabled(): Promise<Set<string>>;
  /** Installed views Matrix refuses to launch, with why (B6). Built-ins are never killed. */
  killed?(): Promise<ReadonlyMap<string, "security" | "abuse" | "broken" | "policy">>;
  /** Installed views the watchdog marked crashed (B5); built-ins never crash out of the list. */
  crashed?(): Promise<ReadonlySet<string>>;
  /**
   * Sandboxed views from installed apps' `contributes.views` (B5). Each entry
   * is already validated; refused manifests come back in `excluded`.
   */
  installed?(): Promise<{ items: InstalledViewSummary[]; excluded: ViewList["excluded"] }>;
}

/** An installed view with the slug of the app that contributes it (named on exclusions, never listed). */
export type InstalledViewSummary = ViewSummary & { app?: string };

/** `views.list`: built-ins first in picker order, then first-party skins, then installed views (spec 2773 V1, V3). */
export async function listViews(sources: ViewRegistrySources): Promise<ViewList> {
  const disabled = await sources.disabled();
  const builtins: ViewSummary[] = BUILTIN_VIEW_SUMMARIES.map((view) => {
    // The default view cannot be disabled; there must always be somewhere to land.
    const enabled = view.id === DEFAULT_VIEW_ID || !disabled.has(view.id);
    return { ...view, enabled, isDefault: view.id === DEFAULT_VIEW_ID, state: enabled ? "ready" : "disabled" };
  });
  const installed = sources.installed ? await sources.installed() : { items: [], excluded: [] };
  const killed = sources.killed ? await sources.killed() : new Map<string, never>();
  const crashed = sources.crashed ? await sources.crashed() : new Set<string>();
  const seen = new Set(builtins.map((view) => view.id));
  const excluded = [...installed.excluded];
  const items = [...builtins];
  for (const { app, ...view } of installed.items) {
    // The contributing app's slug; the id fragment only for a source that doesn't say.
    const appName = app ?? view.id.slice(5, 69);
    if (seen.has(view.id)) {
      excluded.push({ app: appName, reason: "duplicate_id" });
      continue;
    }
    if (items.length >= MAX_LISTED_VIEWS) {
      excluded.push({ app: appName, reason: "too_many" });
      continue;
    }
    seen.add(view.id);
    const killReason = killed.get(view.id);
    if (killReason) {
      // B6: a killed view stays listed with its reason, so the owner sees why it's gone; it never launches.
      items.push({ ...view, enabled: false, state: "killed", killReason });
      continue;
    }
    const enabled = !disabled.has(view.id);
    items.push({ ...view, enabled, state: !enabled ? "disabled" : crashed.has(view.id) ? "crashed" : view.state });
  }
  return ViewListSchema.parse({ items, excluded: excluded.slice(0, MAX_LISTED_VIEWS) });
}
