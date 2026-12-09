import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { safeLaunchPath } from "./model";
import { useApps } from "./store";

/** Apps tab kinds: the Store, and one tab per running app. */
export const KIND = { store: "apps.store", app: "apps.app" } as const;
export const appTabId = (slug: string) => `${KIND.app}:${slug}`;

export function openStore(ctx: ShellContext, view: "discover" | "mine" = "discover"): void {
  const id = ctx.openTab({ id: KIND.store, kind: KIND.store, title: "Matrix Store", computer: ctx.computers[0]?.slot ?? null, params: { view } });
  useWorkspace.getState().updateTab(id, { params: { view } });
}

/** Opens an app from the computer in its own tab and remembers it as recently used. */
export function openApp(ctx: ShellContext, app: { slug: string; name: string; launchUrl: string }): boolean {
  const path = safeLaunchPath(app.launchUrl);
  if (!path) return false;
  useApps.getState().touch(app.slug);
  ctx.openTab({ id: appTabId(app.slug), kind: KIND.app, title: app.name, computer: ctx.computers[0]?.slot ?? null, params: { slug: app.slug, path } });
  return true;
}

/** Picking Apps on the rail brings an Apps tab forward unless one already is. */
export function focusOnRailEnter(ctx: ShellContext): void {
  const { tabs, activeTabId } = useWorkspace.getState();
  const active = tabs.find((tab) => tab.id === activeTabId);
  if (!active?.kind.startsWith("apps.")) openStore(ctx);
}
