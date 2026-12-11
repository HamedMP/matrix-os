import { z } from "zod/v4";
import { StudioComputerIdSchema } from "#studio/computer-id";
import {
  applyUiConfigPatch, defaultUiConfig, SidebarSectionV1KindSchema, UiConfigPatchInputSchema, UiConfigSchemas,
  type UiConfig, type UiConfigPatchInput,
} from "#studio/ui-config";

const BuiltInKind = z.enum([...SidebarSectionV1KindSchema.options, "computers", "projects"]);
const ItemKind = z.enum(["terminal", "agent", "chat"]);
const StatusKind = z.enum(["working", "needs-you", "done", "failed", "idle", "offline", "none"]);
const DisplayText = (limit: number) => z.string().trim().min(1).max(limit).regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u);
const FilterOptions = <T extends z.ZodType>(value: T) => z.array(value).min(1).max(16)
  .refine((items) => new Set(items).size === items.length, "Duplicate filter value");

export const SidebarCustomSectionFilterSchema = z.strictObject({
  computerIds: FilterOptions(StudioComputerIdSchema).optional(),
  spaceIds: FilterOptions(z.uuid()).optional(),
  itemKinds: FilterOptions(ItemKind).optional(),
  statuses: FilterOptions(StatusKind).optional(),
  titleContains: DisplayText(80).optional(),
});

const visibility = { collapsed: z.boolean().optional(), hidden: z.boolean().optional() };
export const SidebarSectionV2Schema = z.union([
  z.strictObject({ kind: BuiltInKind, ...visibility }),
  z.strictObject({
    kind: z.literal("custom"), ...visibility,
    id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)
      .refine((id) => !BuiltInKind.safeParse(id).success && id !== "custom", "Reserved section ID"),
    title: DisplayText(80), filter: SidebarCustomSectionFilterSchema,
  }),
]);
export type SidebarSectionV2 = z.infer<typeof SidebarSectionV2Schema>;
export type SidebarCustomSectionFilter = z.infer<typeof SidebarCustomSectionFilterSchema>;

const isLegacySection = (section: SidebarSectionV2): section is UiConfig<"sidebar">["sections"][number] & { hidden?: boolean } =>
  SidebarSectionV1KindSchema.safeParse(section.kind).success;

const Sections = z.array(SidebarSectionV2Schema).max(16).superRefine((sections, ctx) => {
  const customIds = sections.flatMap((section) => section.kind === "custom" ? [section.id] : []);
  if (new Set(customIds).size !== customIds.length || sections.filter(isLegacySection).length > 8) {
    ctx.addIssue({ code: "custom", message: "Duplicate custom section or too many legacy sections" });
  }
});

export const SidebarUiConfigV2Schema = UiConfigSchemas.sidebar.extend({
  version: z.literal(2), sections: Sections,
  density: z.enum(["compact", "comfortable"]),
  style: z.strictObject({ spaceMark: z.enum(["color", "star"]) }),
  layout: z.strictObject({ split: z.number().int().min(20).max(80) }),
});
export type SidebarUiConfigV2 = z.infer<typeof SidebarUiConfigV2Schema>;

const legacyDefaults = defaultUiConfig("sidebar");
const HistoricalSidebarV1Schema = UiConfigSchemas.sidebar.extend({
  thenBy: UiConfigSchemas.sidebar.shape.thenBy.default(legacyDefaults.thenBy),
  idleShelfDays: UiConfigSchemas.sidebar.shape.idleShelfDays.default(legacyDefaults.idleShelfDays),
});

function upgradeSidebarV1(config: UiConfig<"sidebar">): SidebarUiConfigV2 {
  return { ...config, version: 2, density: "comfortable", style: { spaceMark: "color" }, layout: { split: 50 } };
}

export function defaultSidebarUiConfigV2(): SidebarUiConfigV2 {
  return upgradeSidebarV1(defaultUiConfig("sidebar"));
}

/** Normalize known historical v1 storage fields. Wire replies still use the strict current schema. */
export function parseSidebarUiConfig(value: unknown): SidebarUiConfigV2 | null {
  const v2 = SidebarUiConfigV2Schema.safeParse(value);
  if (v2.success) return v2.data;
  const v1 = HistoricalSidebarV1Schema.safeParse(value);
  return v1.success ? upgradeSidebarV1(v1.data) : null;
}

export function projectSidebarUiConfig(config: SidebarUiConfigV2): UiConfig<"sidebar"> {
  const { density, style, layout, sections, ...legacy } = config;
  return {
    ...legacy, version: 1,
    sections: sections.filter(isLegacySection).map(({ kind, collapsed }) =>
      collapsed === undefined ? { kind } : { kind, collapsed }),
  };
}

function legacySections(
  current: SidebarSectionV2[], next: UiConfig<"sidebar">["sections"],
): SidebarSectionV2[] | null {
  const before = current.filter(isLegacySection);
  const group = (sections: UiConfig<"sidebar">["sections"], count: number) =>
    sections.slice(0, count).map(({ kind }) => kind).sort().join(",");
  let index = 0;
  const merged: SidebarSectionV2[] = [];
  for (const section of current) {
    const compatible = isLegacySection(section);
    if ((!compatible || section.hidden !== undefined) && group(before, index) !== group(next, index)) return null;
    if (!compatible) {
      merged.push(section);
      continue;
    }
    const desired = next[index++];
    if (section.hidden !== undefined) {
      if (desired?.kind !== section.kind) return null;
      merged.push({ ...desired, hidden: section.hidden });
    } else if (desired) {
      merged.push(desired);
    }
  }
  return [...merged, ...next.slice(index)];
}

/** Whether a legacy undo/reset would leave the full v2-only values and positions unchanged. */
export function preservesSidebarV2Fields(current: SidebarUiConfigV2, candidate: SidebarUiConfigV2): boolean {
  function extra(config: SidebarUiConfigV2) {
    return {
      density: config.density, style: config.style, layout: config.layout,
      sections: config.sections.flatMap((section, index) => {
        if (!isLegacySection(section)) return [{ index, section }];
        return section.hidden === undefined ? [] : [{ index, section: { kind: section.kind, hidden: section.hidden } }];
      }),
    };
  }
  return JSON.stringify(extra(current)) === JSON.stringify(extra(candidate));
}

export type SidebarUiPatchResult =
  | { ok: true; config: SidebarUiConfigV2 }
  | { ok: false; reason: "conflict" }
  | { ok: false; reason: "invalid"; detail: string };

export function applySidebarUiConfigPatch(
  current: SidebarUiConfigV2, input: UiConfigPatchInput, version: 1 | 2 = 2,
): SidebarUiPatchResult {
  if (input.baseRevision !== current.revision) return { ok: false, reason: "conflict" };
  const parsedInput = UiConfigPatchInputSchema.safeParse(input);
  if (!parsedInput.success) return { ok: false, reason: "invalid", detail: "Invalid sidebar patch" };
  const { patch } = parsedInput.data;
  if (version === 1) {
    const applied = applyUiConfigPatch("sidebar", projectSidebarUiConfig(current), parsedInput.data);
    if (!applied.ok) return applied;
    const sections = Object.hasOwn(patch, "sections") ? legacySections(current.sections, applied.config.sections) : current.sections;
    if (!sections) return { ok: false, reason: "invalid", detail: "Legacy patch moves a protected sidebar section" };
    const candidate = SidebarUiConfigV2Schema.safeParse({ ...current, ...applied.config, sections, version: 2 });
    return candidate.success ? { ok: true, config: candidate.data } : { ok: false, reason: "invalid", detail: "Invalid sidebar config" };
  }

  const allowed = SidebarUiConfigV2Schema.shape;
  if (Object.keys(patch).some((key) => key === "version" || key === "revision" || !Object.hasOwn(allowed, key))) {
    return { ok: false, reason: "invalid", detail: "Unknown sidebar config key" };
  }
  const merged = { ...current, ...patch, revision: current.revision + 1 };
  if (patch.decorations && typeof patch.decorations === "object" && !Array.isArray(patch.decorations)) {
    merged.decorations = { ...current.decorations, ...patch.decorations };
  }
  const parsed = SidebarUiConfigV2Schema.safeParse(merged);
  if (parsed.success) return { ok: true, config: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, reason: "invalid", detail: (issue?.path.map(String).join(".") || "Invalid sidebar config").slice(0, 200) };
}
