import type { NewTabAction } from "@/platform/feature";

/**
 * The New… menu (Figma L7.1 `3184:125248`): New chat / terminal / agent session, then New
 * project / rabbit / app, then New doc / sheet / schedule / folder, then everything else a
 * feature can open. Names follow Figma only where the action really creates that thing.
 */
export interface NewMenuItem { action: NewTabAction; label: string }
export interface NewMenuGroup { id: "sessions" | "make" | "docs" | "open"; label: string | null; items: NewMenuItem[] }

const PLACES: Record<string, { group: NewMenuGroup["id"]; label?: string; rank: number }> = {
  "chat.new-tab": { group: "sessions", label: "New chat", rank: 0 },
  "terminals.new": { group: "sessions", label: "New terminal", rank: 1 },
  "agents.new-tab": { group: "sessions", label: "New agent session", rank: 2 },
  "terminals.agent": { group: "sessions", label: "New agent in a terminal…", rank: 3 },
  "studio.add-project": { group: "make", label: "New project…", rank: 0 },
  "rabbits.new": { group: "make", label: "New rabbit", rank: 1 },
  "apps.new": { group: "make", label: "New app", rank: 2 },
  "docs.new": { group: "docs", label: "New doc", rank: 0 },
  "sheets.new": { group: "docs", label: "New sheet", rank: 1 },
  "schedules.new-tab": { group: "docs", label: "New schedule…", rank: 2 },
  "files.new-folder": { group: "docs", label: "New folder", rank: 3 },
};

const ORDER: NewMenuGroup["id"][] = ["sessions", "make", "docs", "open"];

export function newMenuGroups(actions: readonly NewTabAction[]): NewMenuGroup[] {
  const groups = new Map<NewMenuGroup["id"], (NewMenuItem & { rank: number })[]>();
  for (const action of actions) {
    const place = PLACES[action.id];
    // An action may name its own group through its id prefix only via PLACES; the rest is "Open".
    const group = place?.group ?? "open";
    const list = groups.get(group) ?? [];
    list.push({ action, label: place?.label ?? action.label, rank: place?.rank ?? 100 + action.order });
    groups.set(group, list);
  }
  return ORDER.flatMap((id) => {
    const items = groups.get(id);
    if (!items?.length) return [];
    items.sort((a, b) => a.rank - b.rank || a.action.order - b.action.order);
    return [{ id, label: id === "open" ? "Open" : null, items: items.map(({ action, label }) => ({ action, label })) }];
  });
}
