import { defaultUiConfig, type UiConfig } from "@matrix-os/contracts/studio";

/**
 * The sidebar's config is the owner-global `sidebar` surface of the composable UI contract (@matrix-os/contracts/studio
 * `UiConfigSchemas.sidebar`), read and patched by the hosts through `useUiConfig(source, "sidebar")`. This module only
 * reads it for the model: lenses, zones and pins. Slice 1b (requests/sidebar-option-a.md "MODEL v2"; Figma 97.2).
 */
export type SidebarConfig = UiConfig<"sidebar">;
/**
 * Then by (Figma 97.2: Status · Folder · Nothing). The contract allows "status" | "none" today; "folder" is accepted
 * locally until herdr-parity adds it (hosts keep it for the session and map an unknown persisted value to "status").
 */
export type SidebarThenBy = SidebarConfig["thenBy"] | "folder";
export const SIDEBAR_THEN_BY = ["status", "folder", "none"] as const satisfies readonly SidebarThenBy[];

/** A persisted or patched Then by value; anything this build does not know reads as Status (the default). */
export function normalizeSidebarThenBy(value: unknown): SidebarThenBy {
  return value === "folder" || value === "none" ? value : "status";
}

/** The fields buildSidebarModel reads. */
export type SidebarModelConfig = Pick<SidebarConfig, "groupBy" | "sections" | "pins" | "idleShelfDays"> & { thenBy: SidebarThenBy };

/**
 * Lenses in the switcher's order (Hamed 14:4x: projects are folders). The Project lens groups by folder; the config's
 * `folder` value stays accepted as its alias but is not offered.
 */
export const SIDEBAR_GROUP_BY = ["workspace", "space", "project", "computer", "status"] as const satisfies readonly SidebarConfig["groupBy"][];
export type SidebarGroupBy = SidebarConfig["groupBy"];

/** The lens a config value shows: `folder` is Project. */
export function sidebarLens(groupBy: SidebarGroupBy): Exclude<SidebarGroupBy, "folder"> {
  return groupBy === "folder" ? "project" : groupBy;
}

const SIDEBAR_LENS_LABELS: Record<Exclude<SidebarGroupBy, "folder">, string> = {
  workspace: "Space", space: "Space", project: "Project", computer: "Computer", status: "Status",
};

export function groupByLabel(value: SidebarGroupBy): string {
  return SIDEBAR_LENS_LABELS[sidebarLens(value)];
}

export const DEFAULT_SIDEBAR_CONFIG: SidebarConfig = defaultUiConfig("sidebar");

/**
 * Zones (t14m: idleShelfDays = 7 is the one auto-settle setting; no separate Idle zone): Pinned and Live. Idle items stay
 * on their group's Idle shelf; done items idle past `idleShelfDays` settle and leave Live (sidebar-items `itemAttention`).
 */
export const SIDEBAR_ZONES = ["pinned", "live"] as const;
export type SidebarZone = (typeof SIDEBAR_ZONES)[number];

const LEGACY_SECTIONS: ReadonlySet<string> = new Set(["spaces", "scoped-list", "chats"]);

/**
 * The zones to show, in order, with whether each starts collapsed. Slice 1 section ids (spaces, scoped-list, chats)
 * were all parts of today's live list: they map to Live. A persisted `idle` section (the retired Idle zone; the
 * contract default still lists it) is skipped. A config with only slice 1 ids (or none) predates the zones and shows both.
 */
export function sidebarZones(config: Pick<SidebarConfig, "sections">): Array<{ zone: SidebarZone; collapsed: boolean }> {
  const out: Array<{ zone: SidebarZone; collapsed: boolean }> = [];
  let modern = false;
  for (const section of config.sections) {
    if (!LEGACY_SECTIONS.has(section.kind)) modern = true;
    if (section.kind === "idle") continue;
    const zone: SidebarZone = LEGACY_SECTIONS.has(section.kind) ? "live" : (section.kind as SidebarZone);
    if (out.some((entry) => entry.zone === zone)) continue;
    out.push({ zone, collapsed: section.collapsed ?? false });
  }
  if (modern) return out;
  return SIDEBAR_ZONES.map((zone) => ({ zone, collapsed: out.find((entry) => entry.zone === zone)?.collapsed ?? false }));
}

/** What a pinned scope points at: a space (`sp:` key or space id), a project (id or name), or a computer id. */
export type SidebarPinnedScope = { kind: "space" | "project" | "computer" | "folder"; id: string };

/** Pinned row keys (`t:…`, `a:…`, `chat:…`; contract kind "terminal"), in pin order. */
export function sidebarPinnedItemKeys(config: Pick<SidebarConfig, "pins">): string[] {
  return config.pins.filter((pin) => pin.kind === "terminal").map((pin) => pin.id);
}

export function sidebarPinnedScopes(config: Pick<SidebarConfig, "pins">): SidebarPinnedScope[] {
  return config.pins.filter((pin): pin is SidebarPinnedScope => pin.kind !== "terminal");
}
