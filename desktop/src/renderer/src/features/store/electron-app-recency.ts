import { create } from "zustand";
import { useTabs, type Tab } from "../../stores/tabs";

/** How many recently focused apps are remembered; the Apps pane shows three. */
const MAX_REMEMBERED = 20;

/** The app slugs the owner focused, most recent first (bounded). */
export const useAppRecency = create<{ slugs: string[] }>(() => ({ slugs: [] }));

let stopTracking: (() => void) | null = null;

/**
 * Remembers each app tab as it becomes active, so Recently used keeps the order the owner used apps
 * in after focus moves to Chat or a terminal (Figma 3b.8). Idempotent; returns nothing to undo because
 * it lives as long as the renderer.
 */
export function trackAppRecency(): void {
  if (stopTracking) return;
  const note = (activeTabId: string | null, tabs: readonly Tab[]) => {
    const tab = tabs.find(candidate => candidate.id === activeTabId);
    if (tab?.kind !== "app" || !tab.slug) return;
    const slug = tab.slug;
    useAppRecency.setState(state => (state.slugs[0] === slug ? state : { slugs: [slug, ...state.slugs.filter(known => known !== slug)].slice(0, MAX_REMEMBERED) }));
  };
  note(useTabs.getState().activeTabId, useTabs.getState().tabs);
  stopTracking = useTabs.subscribe((state, previous) => {
    if (state.activeTabId !== previous.activeTabId) note(state.activeTabId, state.tabs);
  });
}

/**
 * Open app slugs for Recently used: the active app first, then the ones focused most recently, then
 * any other open app tab, newest first.
 */
export function recentOpenAppSlugs(remembered: readonly string[], appTabs: readonly Tab[], activeTabId: string | null): string[] {
  const open = new Set(appTabs.map(tab => tab.slug ?? "").filter(Boolean));
  const active = appTabs.find(tab => tab.id === activeTabId)?.slug;
  const ordered = new Set<string>();
  if (active) ordered.add(active);
  for (const slug of remembered) if (open.has(slug)) ordered.add(slug);
  for (const tab of [...appTabs].reverse()) if (tab.slug) ordered.add(tab.slug);
  return [...ordered];
}
