import { BUILTIN_VIEW_SUMMARIES, DEFAULT_VIEW_ID, type ViewId, type ViewList, type ViewSummary, type ViewTier } from "@matrix-os/contracts/view-registry";

/** The built-in layouts, known without asking a server, so the picker works before or without `views.list`. */
const LOCAL_BUILTINS: ViewSummary[] = BUILTIN_VIEW_SUMMARIES.filter((view) => view.tier === "builtin")
  .map((view) => ({ ...view, enabled: true, isDefault: view.id === DEFAULT_VIEW_ID, state: "ready" as const }));

/** Frame 21.6: "Built-in" (the three layouts), then "Installed" (skins and sandboxed views). Disabled views are left out. */
export interface ViewPickerSection { id: "builtin" | "installed"; label: string; rows: ViewSummary[] }

export function viewPickerSections(list: ViewList | null): ViewPickerSection[] {
  const items = (list?.items ?? []).filter((view) => view.enabled && view.state !== "killed" && view.state !== "crashed");
  const listed = items.filter((view) => view.tier === "builtin");
  const builtin = listed.length > 0 ? listed : LOCAL_BUILTINS;
  const installed = items.filter((view) => view.tier !== "builtin");
  return [
    { id: "builtin", label: "Built-in", rows: builtin },
    { id: "installed", label: "Installed", rows: installed },
  ];
}

export const TIER_BADGE: Readonly<Record<ViewTier, string | null>> = Object.freeze({
  builtin: null,
  first_party: "First-party",
  sandboxed: "Sandboxed",
});

/** Delays (spec 2773 UX): skeleton only after 150 ms, prewarm after 120 ms of hover intent, 300 ms leave grace. */
export const SKELETON_DELAY_MS = 150;
export const PREWARM_INTENT_MS = 120;
export const LEAVE_GRACE_MS = 300;
export const MAX_WARM_VIEW_HOSTS = 2;

/** Which view hosts stay warm: at most two, least recently hovered evicted first. */
export function createWarmHosts(max = MAX_WARM_VIEW_HOSTS) {
  const warm: ViewId[] = [];
  return {
    /** Marks a view warm; returns the view evicted to make room, if any. */
    touch(view: ViewId): ViewId | null {
      const at = warm.indexOf(view);
      if (at >= 0) warm.splice(at, 1);
      warm.push(view);
      return warm.length > max ? warm.shift()! : null;
    },
    list: (): readonly ViewId[] => [...warm],
  };
}

/** Moves the keyboard focus through the selectable rows (views, then the two action rows). */
export function nextIndex(current: number, count: number, key: string): number {
  if (count === 0) return -1;
  if (key === "ArrowDown") return current < 0 ? 0 : (current + 1) % count;
  if (key === "ArrowUp") return current < 0 ? count - 1 : (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return current;
}
