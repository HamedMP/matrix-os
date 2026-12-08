import {
  BUILTIN_VIEW_SUMMARIES, DEFAULT_VIEW_ID, MAX_LISTED_VIEWS, ViewListSchema, type ViewList, type ViewSummary,
} from "@matrix-os/contracts/view-registry";

export interface ViewRegistrySources {
  /** View ids the owner disabled. */
  disabled(): Promise<Set<string>>;
  /**
   * Sandboxed views from installed apps' `contributes.views` (B5). Each entry
   * is already validated; refused manifests come back in `excluded`.
   */
  installed?(): Promise<{ items: ViewSummary[]; excluded: ViewList["excluded"] }>;
}

/** `views.list`: built-ins first in picker order, then first-party skins, then installed views (spec 2773 V1, V3). */
export async function listViews(sources: ViewRegistrySources): Promise<ViewList> {
  const disabled = await sources.disabled();
  const builtins: ViewSummary[] = BUILTIN_VIEW_SUMMARIES.map((view) => {
    // The default view cannot be disabled; there must always be somewhere to land.
    const enabled = view.id === DEFAULT_VIEW_ID || !disabled.has(view.id);
    return { ...view, enabled, isDefault: view.id === DEFAULT_VIEW_ID, state: enabled ? "ready" : "disabled" };
  });
  const installed = sources.installed ? await sources.installed() : { items: [], excluded: [] };
  const seen = new Set(builtins.map((view) => view.id));
  const excluded = [...installed.excluded];
  const items = [...builtins];
  for (const view of installed.items) {
    if (seen.has(view.id)) {
      excluded.push({ app: view.id.slice(5, 69), reason: "duplicate_id" });
      continue;
    }
    if (items.length >= MAX_LISTED_VIEWS) {
      excluded.push({ app: view.id.slice(5, 69), reason: "too_many" });
      continue;
    }
    seen.add(view.id);
    const enabled = !disabled.has(view.id);
    items.push({ ...view, enabled, state: enabled ? view.state : "disabled" });
  }
  return ViewListSchema.parse({ items, excluded: excluded.slice(0, MAX_LISTED_VIEWS) });
}
