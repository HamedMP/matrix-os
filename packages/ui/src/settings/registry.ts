import type { ComponentType } from "react";

/**
 * The Settings page registry (spec 2792 LC-11; interfaces.md
 * `registerSettingsPage` / `SettingsSectionRegistry`). A page is listed only
 * when its owner registers it; there is no hidden list. Groups follow the
 * 18.9 information architecture (Figma 3088:38737, 3g.1 3048:9886).
 */
export const SETTINGS_GROUPS = [
  { id: "ai", label: "AI" },
  { id: "connect", label: "Connect" },
  { id: "workspace", label: "Workspace" },
  { id: "interface", label: "Interface" },
  { id: "account", label: "Account" },
  { id: "advanced", label: "Advanced" },
] as const;
export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

/** What a host passes every page (open state, host callbacks); pages read only what they need. */
export type SettingsHostContext = Readonly<Record<string, unknown>>;
export interface SettingsPageProps {
  context: SettingsHostContext;
  /** The tab a deep link named (for example "agent-access"); pages without tabs ignore it. */
  tab?: string;
  /** Opens another Settings page by id, so the header and nav follow instead of the page drawing a second location. */
  onNavigate?: (pageId: string) => void;
  /** The Studio host's Back to app action, when Settings is hosted in the workspace. */
  onReturnToApp?: () => void;
}

export interface SettingsPage {
  id: string;
  group: SettingsGroupId;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Loads the page component; called on first view and prefetched on hover or focus. */
  load: () => Promise<ComponentType<SettingsPageProps>>;
  /** A hook returning a short nav badge ("1 failed", "2 of 3"), or null for none. */
  badge?: () => string | null;
  /** Owner flag; a page whose flag is off is not listed. */
  flag?: string;
  /** Position within its group (lower first); ties sort by label. */
  order?: number;
  /** Extra search words. */
  keywords?: readonly string[];
}

export const SETTINGS_REGISTRY_CAP = 64;
/** Mounted Settings views subscribe; a 257th subscriber is a leak, refused rather than evicting a live one. */
export const SETTINGS_LISTENER_CAP = 256;
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

export interface SettingsRegistry {
  register(page: SettingsPage): () => void;
  list(): readonly SettingsPage[];
  get(id: string): SettingsPage | undefined;
  subscribe(listener: () => void): () => void;
  clear(): void;
}

export function createSettingsRegistry(): SettingsRegistry {
  const entries = new Map<string, SettingsPage>();
  const listeners = new Set<() => void>();
  let snapshot: readonly SettingsPage[] = [];
  const publish = () => {
    snapshot = [...entries.values()];
    for (const listener of [...listeners]) listener();
  };
  return {
    register(page) {
      if (!ID.test(page.id)) throw new Error(`[settings] invalid page id "${page.id}"`);
      if (entries.has(page.id)) throw new Error(`[settings] duplicate page id "${page.id}"`);
      if (entries.size >= SETTINGS_REGISTRY_CAP) throw new Error(`[settings] registry is full (${SETTINGS_REGISTRY_CAP})`);
      entries.set(page.id, page);
      publish();
      return () => {
        if (entries.get(page.id) !== page) return;
        entries.delete(page.id);
        publish();
      };
    },
    list: () => snapshot,
    get: (id) => entries.get(id),
    subscribe(listener) {
      if (listeners.size >= SETTINGS_LISTENER_CAP) throw new Error(`[settings] too many registry subscribers (${SETTINGS_LISTENER_CAP})`);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      entries.clear();
      publish();
    },
  };
}

export const settingsPages: SettingsRegistry = createSettingsRegistry();
export const registerSettingsPage = (page: SettingsPage): (() => void) => settingsPages.register(page);

const GROUP_RANK = new Map<string, number>(SETTINGS_GROUPS.map((group, index) => [group.id, index]));

/**
 * Registered pages whose flag is on, in group order, then `order`, then label.
 * Fail closed: without a reader every flagged page is hidden.
 */
export function visibleSettingsPages(
  pages: readonly SettingsPage[],
  flagOn: (flag: string) => boolean = () => false,
): SettingsPage[] {
  return pages
    .filter((page) => !page.flag || flagOn(page.flag))
    .sort((a, b) => (GROUP_RANK.get(a.group)! - GROUP_RANK.get(b.group)!)
      || ((a.order ?? 100) - (b.order ?? 100))
      || a.label.localeCompare(b.label));
}

/** Case-insensitive match on label, id and keywords. */
export function matchesSettingsSearch(page: SettingsPage, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [page.label, page.id, ...(page.keywords ?? [])].some((text) => text.toLowerCase().includes(needle));
}
