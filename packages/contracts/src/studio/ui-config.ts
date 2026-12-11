import { z } from "zod/v4";
import { STUDIO_LOCKED_RAIL_ITEMS, StudioRailItemIdSchema, STUDIO_MAX_RAIL_ITEMS } from "#studio/rail-prefs";

/**
 * Composable UI (Hamed 14:0x): the sidebar, rail, tabs and status bar render from one
 * owner-global config per surface, behind one API for hosts, agents and the CLI. Patches are
 * declarative, schema-capped and revision-guarded; a broken hand edit never replaces the last
 * good config. Shapes agreed with fid-shell (sidebar) and WS-3 (rail, tabs, status bar).
 */
export const UI_CONFIG_SURFACES = ["sidebar", "rail", "tabs", "statusbar"] as const;
export type UiConfigSurface = (typeof UI_CONFIG_SURFACES)[number];
export const UiConfigSurfaceSchema = z.enum(UI_CONFIG_SURFACES);

const Revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** One setting (t14m, Hamed 14:3x): idle days before a done item auto-settles; the attention contract derives from it. */
export const SIDEBAR_IDLE_SHELF_DEFAULT_DAYS = 7;
/** Opaque row keys (`t:<computer>:<ws>:<tab>`, `sp:<computer>:<space>`), never interpreted here. */
const RowKey = z.string().min(1).max(160).regex(/^[A-Za-z0-9:_./-]+$/);
const SegmentId = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/);
const MAX_PINS = 64;
const MAX_SEGMENTS = 32;
export const SidebarSectionV1KindSchema = z.enum(["pinned", "live", "idle", "spaces", "scoped-list", "chats"]);

const SidebarFields = {
  groupBy: z.enum(["workspace", "space", "project", "computer", "status", "folder"]),
  /** Lenses (Figma 97.2): within a group, subheaders by status (Needs you · Running · Idle · Done), by folder, or none. */
  thenBy: z.enum(["status", "folder", "none"]),
  // Zones pinned | live | idle; the earlier ids stay valid so saved configs keep loading.
  sections: z.array(z.strictObject({ kind: SidebarSectionV1KindSchema, collapsed: z.boolean().optional() })).max(8),
  decorations: z.strictObject({
    agentIcon: z.boolean(), status: z.boolean(), meta: z.boolean(), badges: z.boolean(), treeLines: z.boolean(),
  }),
  pins: z.array(z.strictObject({ kind: z.enum(["terminal", "space", "project", "folder", "computer"]), id: RowKey })).max(MAX_PINS),
  favourites: z.array(z.strictObject({ kind: z.enum(["terminal", "space", "project", "folder", "computer"]), id: RowKey })).max(MAX_PINS),
  /** Days without activity before a done item settles out of Done (Figma 97.7; the 'Idle Nd+' zone of 95.9 is superseded). */
  idleShelfDays: z.number().int().min(1).max(30),
};
const RailIds = z.array(StudioRailItemIdSchema.refine((id) => !(STUDIO_LOCKED_RAIL_ITEMS as readonly string[]).includes(id))).max(STUDIO_MAX_RAIL_ITEMS);
const RailFields = { order: RailIds, hidden: RailIds };
const TabsFields = { pinned: z.array(RowKey).max(MAX_PINS) };
const StatusbarFields = { left: z.array(SegmentId).max(MAX_SEGMENTS), right: z.array(SegmentId).max(MAX_SEGMENTS), hidden: z.array(SegmentId).max(MAX_SEGMENTS) };

const FIELDS = { sidebar: SidebarFields, rail: RailFields, tabs: TabsFields, statusbar: StatusbarFields } as const;
const header = { version: z.literal(1), revision: Revision };

export const UiConfigSchemas = {
  sidebar: z.strictObject({ ...header, ...SidebarFields }),
  rail: z.strictObject({ ...header, ...RailFields }),
  tabs: z.strictObject({ ...header, ...TabsFields }),
  statusbar: z.strictObject({ ...header, ...StatusbarFields }),
} as const;
export type UiConfig<S extends UiConfigSurface = UiConfigSurface> = z.infer<(typeof UiConfigSchemas)[S]>;

const DEFAULTS: { [S in UiConfigSurface]: UiConfig<S> } = {
  sidebar: {
    version: 1, revision: 0, groupBy: "workspace", thenBy: "none",
    sections: [{ kind: "pinned" }, { kind: "live" }, { kind: "idle" }],
    decorations: { agentIcon: true, status: true, meta: true, badges: true, treeLines: true },
    pins: [], favourites: [], idleShelfDays: SIDEBAR_IDLE_SHELF_DEFAULT_DAYS,
  },
  rail: { version: 1, revision: 0, order: [], hidden: [] },
  tabs: { version: 1, revision: 0, pinned: [] },
  statusbar: { version: 1, revision: 0, left: [], right: [], hidden: [] },
};

export function defaultUiConfig<S extends UiConfigSurface>(surface: S): UiConfig<S> {
  return structuredClone(DEFAULTS[surface]);
}

/** A declarative patch: only the surface's own keys; never `version` or `revision`. */
export const UiConfigPatchInputSchema = z.strictObject({
  baseRevision: Revision,
  patch: z.record(z.string().max(32), z.unknown()).refine((patch) => Object.keys(patch).length <= 16),
});
export type UiConfigPatchInput = z.infer<typeof UiConfigPatchInputSchema>;

export type UiConfigResult<S extends UiConfigSurface> =
  | { ok: true; config: UiConfig<S> }
  | { ok: false; reason: "conflict" }
  | { ok: false; reason: "invalid"; detail: string };

/** First issue only, by path: never the offending value (it may be anything an agent wrote). */
function describe(error: z.ZodError): string {
  const issue = error.issues[0];
  const path = issue?.path.map(String).join(".") || "(root)";
  return `${path}: ${issue?.code ?? "invalid"}`.slice(0, 200);
}

/** Merges `patch` over `current`: top-level keys replace, `decorations` merges. Validated whole. */
export function applyUiConfigPatch<S extends UiConfigSurface>(surface: S, current: UiConfig<S>, input: UiConfigPatchInput): UiConfigResult<S> {
  const parsedInput = UiConfigPatchInputSchema.safeParse(input);
  if (!parsedInput.success) return { ok: false, reason: "invalid", detail: describe(parsedInput.error) };
  if (parsedInput.data.baseRevision !== current.revision) return { ok: false, reason: "conflict" };
  const allowed = Object.keys(FIELDS[surface]);
  const unknownKey = Object.keys(parsedInput.data.patch).find((key) => !allowed.includes(key));
  if (unknownKey !== undefined) return { ok: false, reason: "invalid", detail: `${unknownKey.slice(0, 32)}: unknown key` };
  const patch = parsedInput.data.patch as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...current, ...patch, version: 1, revision: current.revision + 1 };
  if (surface === "sidebar" && patch.decorations && typeof patch.decorations === "object") {
    merged.decorations = { ...(current as UiConfig<"sidebar">).decorations, ...(patch.decorations as object) };
  }
  const parsed = UiConfigSchemas[surface].safeParse(merged);
  return parsed.success ? { ok: true, config: parsed.data as UiConfig<S> } : { ok: false, reason: "invalid", detail: describe(parsed.error) };
}

/** A whole file or stored value, as an agent or a person may have written it. */
export function parseUiConfigFile<S extends UiConfigSurface>(surface: S, raw: unknown): { ok: true; config: UiConfig<S> } | { ok: false; reason: string } {
  const parsed = UiConfigSchemas[surface].safeParse(raw);
  return parsed.success ? { ok: true, config: parsed.data as UiConfig<S> } : { ok: false, reason: describe(parsed.error) };
}

/** Sent after a committed write; hosts refetch the surface. */
export const UiConfigEventSchema = z.strictObject({ type: z.literal("ui.config.changed"), surface: UiConfigSurfaceSchema, revision: Revision });
export type UiConfigEvent = z.infer<typeof UiConfigEventSchema>;
