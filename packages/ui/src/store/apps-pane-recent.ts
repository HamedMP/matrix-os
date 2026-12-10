import type { AppsPaneApp, AppsPaneList } from "./AppsSidebarPane.js";

const RECENT_MAX = 3;

/**
 * Recently used from what a host knows is open (Web windows by stacking order, Electron tabs by
 * activity), most recent first: the apps list's entries for those keys, de-duplicated, at most three.
 */
export function recentAppsPaneList(list: AppsPaneList, openKeys: readonly string[], by: "id" | "path"): AppsPaneList {
  if (list.status !== "ready") return list.status === "loading" ? list : { status: "ready", items: [] };
  const byKey = new Map(list.items.map(app => [app[by], app]));
  const items: AppsPaneApp[] = [];
  for (const key of openKeys) {
    const app = byKey.get(key);
    if (app && !items.includes(app)) items.push(app);
    if (items.length === RECENT_MAX) break;
  }
  return { status: "ready", items };
}
