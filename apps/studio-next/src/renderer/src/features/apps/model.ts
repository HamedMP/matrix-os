import { BookOpen, Briefcase, ChartLine, Coins, Gamepad2, HeartPulse, House, Rocket } from "lucide-react";
import type { ComputerApp } from "./api";

/** Store categories in Figma 79.1 order, with their labels and glyphs. */
export const CATEGORIES = [
  { id: "work", label: "Work", icon: Briefcase },
  { id: "money", label: "Money", icon: Coins },
  { id: "sales", label: "Sales", icon: ChartLine },
  { id: "engineering", label: "Engineering", icon: Rocket },
  { id: "home-life", label: "Home & life", icon: House },
  { id: "health", label: "Health", icon: HeartPulse },
  { id: "learning", label: "Learning", icon: BookOpen },
  { id: "games", label: "Games", icon: Gamepad2 },
] as const;

export function categoryLabel(id: string): string {
  return CATEGORIES.find((category) => category.id === id)?.label ?? (id ? id[0]!.toUpperCase() + id.slice(1).replace(/-/g, " ") : "Other");
}

/** Sidebar groups: what the owner made or installed first, then games, both by name. */
export function groupComputerApps(apps: readonly ComputerApp[], query = ""): { apps: ComputerApp[]; games: ComputerApp[] } {
  const needle = query.trim().toLowerCase();
  const visible = apps
    .filter((app) => !needle || `${app.name} ${app.description} ${app.category}`.toLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { apps: visible.filter((app) => app.category !== "games"), games: visible.filter((app) => app.category === "games") };
}

const RECENTS_KEY = "studio.apps.recent";
export const RECENTS_MAX = 6;

/** Most recent first, no duplicates, capped. */
export function pushRecent(recents: readonly string[], slug: string): string[] {
  return [slug, ...recents.filter((item) => item !== slug)].slice(0, RECENTS_MAX);
}

export function readRecents(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(item)).slice(0, RECENTS_MAX) : [];
  } catch (error: unknown) {
    console.warn("[apps] recents unreadable", error instanceof Error ? error.name : "unknown");
    return [];
  }
}

export function writeRecents(recents: readonly string[]): void {
  try {
    globalThis.localStorage?.setItem(RECENTS_KEY, JSON.stringify(recents.slice(0, RECENTS_MAX)));
  } catch (error: unknown) {
    console.warn("[apps] recents not saved", error instanceof Error ? error.name : "unknown");
  }
}

/** "4.8 · 18k installs"; new listings with no ratings say "New". */
export function listingMeta(listing: { category: string; rating: { average: number; count: number }; installCount: number }): string {
  const rating = listing.rating.count > 0 ? `★ ${listing.rating.average.toFixed(1)}` : "New";
  return `${categoryLabel(listing.category)} · ${rating}`;
}

/** Only app paths the computer serves open in an app tab. */
export function safeLaunchPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith("/apps/") || path.includes("..") || /[\s"'<>]/.test(path)) return null;
  return path.endsWith("/") || path.includes("?") ? path : `${path}/`;
}
