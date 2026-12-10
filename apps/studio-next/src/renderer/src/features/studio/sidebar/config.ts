import { z } from "zod/v4";
import { create } from "zustand";
import { readPersisted, writePersisted } from "@/platform/persist";

/**
 * The Studio sidebar as data (requests/composable-ui.md, Hamed approved): what it groups by,
 * which sections show, how rows are decorated. The sidebar renders from this object only, so an
 * agent can change it later through `~/system/ui/sidebar.json` (herdr-parity's store). Until that
 * store's read/subscribe/patch API exists, this device keeps it in localStorage (LOCAL STAND-IN).
 *
 * Declarative and bounded: enums, booleans and capped numbers. No code, no URLs. A bad value never
 * applies: parsing keeps every valid key and defaults the rest; a patch with any bad key is refused.
 */

export const GROUP_BY = ["space", "project", "computer", "status", "folder"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

const SectionSchema = z.object({ id: z.enum(["scopes", "list"]), visible: z.boolean() }).strict();

const FieldSchemas = {
  /**
   * `lenses` (Hamed 14:3x, Figma 97.2): one live list grouped by the lens, then by status.
   * `scopes` (Figma 95.16 option A): computers › spaces & projects, then the selected one's list.
   */
  layout: z.enum(["lenses", "scopes"]),
  groupBy: z.enum(GROUP_BY),
  /** Inside each group: Needs you · Running · Idle · Done subheaders (97.2 "Then by"). */
  thenBy: z.enum(["status", "none"]),
  sections: z.array(SectionSchema).min(1).max(2),
  showProjects: z.boolean(),
  spaceIcon: z.enum(["square", "dot"]),
  rows: z.object({ process: z.boolean(), meta: z.boolean(), status: z.boolean() }).strict(),
  idle: z.object({ enabled: z.boolean(), days: z.number().int().min(1).max(90) }).strict(),
  rowLimit: z.number().int().min(5).max(500),
} as const;

export const SidebarConfigSchema = z.object({ version: z.literal(1), ...FieldSchemas }).strict();
export type SidebarConfig = z.infer<typeof SidebarConfigSchema>;

export const DEFAULT_SIDEBAR_CONFIG: SidebarConfig = {
  version: 1,
  layout: "lenses",
  groupBy: "space",
  thenBy: "status",
  sections: [{ id: "scopes", visible: true }, { id: "list", visible: true }],
  showProjects: true,
  spaceIcon: "square",
  rows: { process: true, meta: true, status: true },
  idle: { enabled: true, days: 3 },
  rowLimit: 25,
};

type Field = keyof typeof FieldSchemas;
const FIELDS = Object.keys(FieldSchemas) as Field[];

/** Reads a stored config. Unknown versions start fresh; within version 1 each key falls back on its own. */
export function parseSidebarConfig(value: unknown): SidebarConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_SIDEBAR_CONFIG;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return DEFAULT_SIDEBAR_CONFIG;
  const next: Record<string, unknown> = { ...DEFAULT_SIDEBAR_CONFIG };
  for (const field of FIELDS) {
    const parsed = FieldSchemas[field].safeParse(raw[field]);
    if (parsed.success) next[field] = parsed.data;
  }
  return SidebarConfigSchema.parse(next);
}

export type PatchResult = { ok: true; config: SidebarConfig } | { ok: false; error: string };

/** JSON-merge on validated top-level keys only: the agent-facing write. All or nothing. */
export function patchSidebarConfig(config: SidebarConfig, patch: unknown): PatchResult {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: "patch must be an object" };
  const next: Record<string, unknown> = { ...config };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (!(FIELDS as readonly string[]).includes(key)) return { ok: false, error: `unknown key ${key.slice(0, 40)}` };
    const parsed = FieldSchemas[key as Field].safeParse(value);
    if (!parsed.success) return { ok: false, error: `invalid ${key}` };
    next[key] = parsed.data;
  }
  return { ok: true, config: SidebarConfigSchema.parse(next) };
}

const STORAGE_KEY = "sidebar.config.v1";

interface ConfigState {
  config: SidebarConfig;
  patch(patch: Partial<Omit<SidebarConfig, "version">>): PatchResult;
}

export const useSidebarConfig = create<ConfigState>((set, get) => ({
  config: parseSidebarConfig(readPersisted(STORAGE_KEY)),
  patch(patch) {
    const result = patchSidebarConfig(get().config, patch);
    if (result.ok) {
      set({ config: result.config });
      writePersisted(STORAGE_KEY, result.config);
    } else {
      console.warn("[studio] sidebar config patch refused", result.error);
    }
    return result;
  },
}));
