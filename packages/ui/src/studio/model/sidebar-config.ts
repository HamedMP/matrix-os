import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod/v4";

/**
 * The declarative sidebar config (sidebar option A, requests/sidebar-option-a.md; Figma 95.1b `3566:282657`).
 * The sidebar is built from this record, so an agent can later change it through `applySidebarConfigPatch`.
 * Bounded and validated: unknown values fall back field by field, never break the sidebar.
 *
 * Persistence: per owner in localStorage for now. TODO(sidebar option A): move to an owner-scoped prefs record on the
 * server (the rail-prefs pattern) so the config follows the owner across devices; this module stays the parser.
 */
export const SIDEBAR_GROUP_BY = ["space", "computer", "project", "folder"] as const;
export type SidebarGroupBy = (typeof SIDEBAR_GROUP_BY)[number];

/** Spaces pane (Space grouping only), the scoped list, and chats. */
export const SIDEBAR_SECTION_IDS = ["spaces", "scoped", "chats"] as const;
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

export const MAX_SIDEBAR_PINS = 50;
const MAX_KEY_LENGTH = 512;
const MAX_STORED_BYTES = 32_000;

const GroupBySchema = z.enum(SIDEBAR_GROUP_BY);
const SectionSchema = z.object({ id: z.enum(SIDEBAR_SECTION_IDS), visible: z.boolean() });
const DecorationsSchema = z.object({ agentIcon: z.boolean(), status: z.boolean(), meta: z.boolean(), badges: z.boolean() });
const PinKeySchema = z.string().min(1).max(MAX_KEY_LENGTH);

export interface SidebarConfig {
  version: 1;
  groupBy: SidebarGroupBy;
  /** Every section once, in display order. */
  sections: ReadonlyArray<{ id: SidebarSectionId; visible: boolean }>;
  /** Per-row decorations: agent/process icon, status lane, meta text, badges. */
  decorations: Readonly<z.infer<typeof DecorationsSchema>>;
  /** Items untouched this many days go to the "Idle Nd+" shelf. */
  idleShelfDays: number;
  /** Pinned row keys (`t:…`, `chat:…`), oldest first; shown in a Pinned group at the top. */
  pins: readonly string[];
}

export const DEFAULT_SIDEBAR_CONFIG: SidebarConfig = {
  version: 1,
  groupBy: "space",
  sections: SIDEBAR_SECTION_IDS.map((id) => ({ id, visible: true })),
  decorations: { agentIcon: true, status: true, meta: true, badges: true },
  idleShelfDays: 3,
  pins: [],
};

const IdleDaysSchema = z.number().int().min(1).max(30);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function parseSections(value: unknown): SidebarConfig["sections"] {
  const out: Array<{ id: SidebarSectionId; visible: boolean }> = [];
  const seen = new Set<SidebarSectionId>();
  for (const raw of Array.isArray(value) ? value.slice(0, 16) : []) {
    const parsed = SectionSchema.safeParse(raw);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    out.push(parsed.data);
  }
  for (const id of SIDEBAR_SECTION_IDS) if (!seen.has(id)) out.push({ id, visible: true });
  return out;
}

/** Deduplicated (the newest occurrence wins its place), capped to the newest MAX_SIDEBAR_PINS. */
function normalizePins(keys: readonly unknown[]): string[] {
  const valid = keys.filter((key): key is string => PinKeySchema.safeParse(key).success);
  const lastIndex = new Map<string, number>();
  valid.forEach((key, index) => lastIndex.set(key, index));
  const deduped = valid.filter((key, index) => lastIndex.get(key) === index);
  return deduped.slice(-MAX_SIDEBAR_PINS);
}

/** Reads any stored or agent-supplied value as a valid config; each bad field falls back to its default. */
export function parseSidebarConfig(value: unknown): SidebarConfig {
  const raw = record(value);
  const groupBy = GroupBySchema.safeParse(raw.groupBy);
  const idle = IdleDaysSchema.safeParse(raw.idleShelfDays);
  const decorationsRaw = record(raw.decorations);
  const decorations: { agentIcon: boolean; status: boolean; meta: boolean; badges: boolean } = { ...DEFAULT_SIDEBAR_CONFIG.decorations };
  for (const key of Object.keys(decorations) as Array<keyof typeof decorations>) {
    if (typeof decorationsRaw[key] === "boolean") decorations[key] = decorationsRaw[key] as boolean;
  }
  return {
    version: 1,
    groupBy: groupBy.success ? groupBy.data : DEFAULT_SIDEBAR_CONFIG.groupBy,
    sections: parseSections(raw.sections),
    decorations,
    idleShelfDays: idle.success ? idle.data : DEFAULT_SIDEBAR_CONFIG.idleShelfDays,
    pins: normalizePins(Array.isArray(raw.pins) ? raw.pins.slice(-MAX_SIDEBAR_PINS * 4) : []),
  };
}

/** A typed change an agent (or the switcher) can apply. Pins change by add/remove so concurrent edits compose. */
export const SidebarConfigPatchSchema = z.strictObject({
  groupBy: GroupBySchema.optional(),
  sections: z.array(SectionSchema).max(SIDEBAR_SECTION_IDS.length * 2).optional(),
  decorations: DecorationsSchema.partial().optional(),
  idleShelfDays: IdleDaysSchema.optional(),
  pins: z.object({
    add: z.array(PinKeySchema).max(MAX_SIDEBAR_PINS).optional(),
    remove: z.array(PinKeySchema).max(MAX_SIDEBAR_PINS * 4).optional(),
  }).optional(),
});
export type SidebarConfigPatch = z.infer<typeof SidebarConfigPatchSchema>;

/** Pure: returns a new config with the patch applied; an invalid patch changes nothing. */
export function applySidebarConfigPatch(config: SidebarConfig, patch: SidebarConfigPatch): SidebarConfig {
  const parsed = SidebarConfigPatchSchema.safeParse(patch);
  if (!parsed.success) {
    console.warn("[studio] sidebar config patch ignored", parsed.error.issues.length);
    return config;
  }
  const p = parsed.data;
  const removed = new Set(p.pins?.remove ?? []);
  const pins = [...config.pins.filter((key) => !removed.has(key)), ...(p.pins?.add ?? [])];
  return parseSidebarConfig({
    ...config,
    ...(p.groupBy ? { groupBy: p.groupBy } : {}),
    ...(p.sections ? { sections: p.sections } : {}),
    ...(p.idleShelfDays !== undefined ? { idleShelfDays: p.idleShelfDays } : {}),
    decorations: { ...config.decorations, ...p.decorations },
    pins,
  });
}

// Per-owner local store. A few owners at most per device (account switches); the cap keeps the cache bounded.
const STORAGE_PREFIX = "matrix.studio.sidebar.config.v1:";
const NO_OWNER = "local";
const MAX_OWNERS_CACHED = 8;
const cache = new Map<string, SidebarConfig>();
const listeners = new Set<() => void>();

function storageKey(owner: string): string {
  return `${STORAGE_PREFIX}${owner}`;
}

function ownerKey(ownerId: string | null | undefined): string {
  return ownerId && ownerId.length <= 128 ? ownerId : NO_OWNER;
}

function readStored(owner: string): SidebarConfig {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(owner));
    if (!raw) return DEFAULT_SIDEBAR_CONFIG;
    if (raw.length > MAX_STORED_BYTES) {
      console.warn("[studio] sidebar config too large; using defaults");
      return DEFAULT_SIDEBAR_CONFIG;
    }
    return parseSidebarConfig(JSON.parse(raw));
  } catch (err: unknown) {
    console.warn("[studio] sidebar config not restored", err instanceof Error ? err.name : "unknown");
    return DEFAULT_SIDEBAR_CONFIG;
  }
}

function current(owner: string): SidebarConfig {
  const hit = cache.get(owner);
  if (hit) return hit;
  const loaded = readStored(owner);
  if (cache.size >= MAX_OWNERS_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(owner, loaded);
  return loaded;
}

function write(owner: string, next: SidebarConfig): void {
  cache.delete(owner);
  cache.set(owner, next);
  try {
    globalThis.localStorage?.setItem(storageKey(owner), JSON.stringify(next));
  } catch (err: unknown) {
    console.warn("[studio] sidebar config not saved", err instanceof Error ? err.name : "unknown");
  }
  for (const listener of [...listeners]) listener();
}

/** Applies a patch to an owner's stored config (the switcher today; an agent tool later). */
export function patchSidebarConfig(ownerId: string | null | undefined, patch: SidebarConfigPatch): SidebarConfig {
  const owner = ownerKey(ownerId);
  const before = current(owner);
  const next = applySidebarConfigPatch(before, patch);
  if (next !== before) write(owner, next);
  return next;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** For both hosts' sidebars: the owner's config and a patch function. `null` owner (dev doors) uses a local key. */
export function useSidebarConfig(ownerId?: string | null): [SidebarConfig, (patch: SidebarConfigPatch) => void] {
  const owner = ownerKey(ownerId);
  const config = useSyncExternalStore(subscribe, () => current(owner), () => DEFAULT_SIDEBAR_CONFIG);
  const patch = useCallback((change: SidebarConfigPatch) => { patchSidebarConfig(owner, change); }, [owner]);
  return [config, patch];
}
