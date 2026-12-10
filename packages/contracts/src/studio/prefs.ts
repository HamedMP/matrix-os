import { z } from "zod/v4";
import { CLIENT_VIEW_MODES } from "#studio/view-list";
import { StudioComputerIdSchema, STUDIO_MAX_COMPUTERS } from "#studio/computer-id";
import { StudioTabRefSchema } from "#studio/tab-ref";

export const STUDIO_SIDEBAR_WIDTH = { min: 220, max: 480, default: 260 } as const;
export const STUDIO_RIGHT_PANEL_WIDTH = { min: 240, max: 560, default: 380 } as const;
export const STUDIO_PANE_SPLIT = { min: 0.2, max: 0.8, default: 0.35 } as const;
export const STUDIO_MAX_OPEN_TABS = 50;
export const STUDIO_MAX_CLOSED_TABS = 20;

const RightPanelTabId = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/);

export const StudioLayoutPrefsV1Schema = z.strictObject({
  version: z.literal(1),
  sidebarWidth: z.number().int().min(STUDIO_SIDEBAR_WIDTH.min).max(STUDIO_SIDEBAR_WIDTH.max),
  sidebarCollapsed: z.boolean(),
  paneSplit: z.number().min(STUDIO_PANE_SPLIT.min).max(STUDIO_PANE_SPLIT.max),
  rightPanel: z.strictObject({
    open: z.boolean(),
    width: z.number().int().min(STUDIO_RIGHT_PANEL_WIDTH.min).max(STUDIO_RIGHT_PANEL_WIDTH.max),
    tab: RightPanelTabId.nullable(),
  }),
});
export type StudioLayoutPrefsV1 = z.infer<typeof StudioLayoutPrefsV1Schema>;

export const DEFAULT_STUDIO_LAYOUT_PREFS: StudioLayoutPrefsV1 = {
  version: 1,
  sidebarWidth: STUDIO_SIDEBAR_WIDTH.default,
  sidebarCollapsed: false,
  paneSplit: STUDIO_PANE_SPLIT.default,
  rightPanel: { open: false, width: STUDIO_RIGHT_PANEL_WIDTH.default, tab: null },
};

export const StudioTabEntrySchema = z.strictObject({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  ref: StudioTabRefSchema,
  title: z.string().max(120),
  pinned: z.boolean().optional(),
  background: z.boolean().optional(),
});
export type StudioTabEntry = z.infer<typeof StudioTabEntrySchema>;

export const StudioTabsPrefsV1Schema = z.strictObject({
  version: z.literal(1),
  open: z.array(StudioTabEntrySchema).max(STUDIO_MAX_OPEN_TABS),
  closed: z.array(StudioTabEntrySchema).max(STUDIO_MAX_CLOSED_TABS),
  activeId: z.string().max(64).nullable(),
  splitId: z.string().max(64).nullable(),
});
export type StudioTabsPrefsV1 = z.infer<typeof StudioTabsPrefsV1Schema>;

export const DEFAULT_STUDIO_TABS_PREFS: StudioTabsPrefsV1 = { version: 1, open: [], closed: [], activeId: null, splitId: null };

export const StudioComputersPrefsV1Schema = z.strictObject({
  version: z.literal(1),
  order: z.array(StudioComputerIdSchema).max(STUDIO_MAX_COMPUTERS),
  lastUsed: StudioComputerIdSchema.nullable(),
  hidden: z.array(StudioComputerIdSchema).max(STUDIO_MAX_COMPUTERS),
  labels: z.record(z.string().max(41), z.string().max(64)).optional(),
});
export type StudioComputersPrefsV1 = z.infer<typeof StudioComputersPrefsV1Schema>;

export const DEFAULT_STUDIO_COMPUTERS_PREFS: StudioComputersPrefsV1 = { version: 1, order: [], lastUsed: null, hidden: [] };

export const FIRST_RUN_CHOICES = ["this-mac", "ssh", "matrix"] as const;
export const FIRST_RUN_FACTS = ["computer-connected", "terminal-opened", "project-opened", "agent-started", "signed-in"] as const;

export const FirstRunStateV1Schema = z.strictObject({
  version: z.literal(1),
  completed: z.boolean(),
  choice: z.enum(FIRST_RUN_CHOICES).nullable(),
  facts: z.array(z.enum(FIRST_RUN_FACTS)).max(FIRST_RUN_FACTS.length),
});
export type FirstRunStateV1 = z.infer<typeof FirstRunStateV1Schema>;

export const DEFAULT_FIRST_RUN_STATE: FirstRunStateV1 = { version: 1, completed: false, choice: null, facts: [] };

/** Persisted shell state; `active` is separate from `desktopShell.mode` so a downgraded build ignores Studio. */
export const StudioShellPrefsV1Schema = z.strictObject({
  version: z.literal(1),
  active: z.boolean(),
  lastNonStudioView: z.enum(CLIENT_VIEW_MODES).exclude(["studio"]),
  layout: StudioLayoutPrefsV1Schema.optional(),
});
export type StudioShellPrefsV1 = z.infer<typeof StudioShellPrefsV1Schema>;

export const DEFAULT_STUDIO_SHELL_PREFS: StudioShellPrefsV1 = { version: 1, active: false, lastNonStudioView: "desktop" };

/**
 * Parses a stored value, returning defaults and how many entries were dropped
 * (for the `studio_prefs_dropped` event). Tabs drop per entry, so one bad tab
 * never loses the rest.
 */
export function parseStudioTabsPrefs(value: unknown): { prefs: StudioTabsPrefsV1; dropped: number } {
  const whole = StudioTabsPrefsV1Schema.safeParse(value);
  if (whole.success) return { prefs: whole.data, dropped: 0 };
  if (!value || typeof value !== "object") return { prefs: DEFAULT_STUDIO_TABS_PREFS, dropped: 0 };
  const raw = value as { open?: unknown; closed?: unknown; activeId?: unknown; splitId?: unknown };
  let dropped = 0;
  const keep = (list: unknown, max: number) => {
    if (!Array.isArray(list)) return [];
    const out: StudioTabEntry[] = [];
    for (const item of list) {
      const parsed = StudioTabEntrySchema.safeParse(item);
      if (parsed.success && out.length < max) out.push(parsed.data);
      else dropped += 1;
    }
    return out;
  };
  const open = keep(raw.open, STUDIO_MAX_OPEN_TABS);
  const closed = keep(raw.closed, STUDIO_MAX_CLOSED_TABS);
  const ids = new Set(open.map((tab) => tab.id));
  const activeId = typeof raw.activeId === "string" && ids.has(raw.activeId) ? raw.activeId : open[0]?.id ?? null;
  const splitId = typeof raw.splitId === "string" && ids.has(raw.splitId) ? raw.splitId : null;
  return { prefs: { version: 1, open, closed, activeId, splitId }, dropped };
}

export function parseWithDefault<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}
