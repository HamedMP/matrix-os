import type { SidebarCustomSectionFilter, SidebarSectionV2, SidebarUiConfigV2 } from "@matrix-os/contracts/studio";
import { clampPaneSplit } from "./layout.js";

const UPPER_KINDS = ["pinned", "computers", "projects"] as const;
type UpperKind = (typeof UPPER_KINDS)[number];

interface BuiltinUpperSection { kind: UpperKind; collapsed?: boolean; hidden?: boolean }
type UpperSection = BuiltinUpperSection | Extract<SidebarSectionV2, { kind: "custom" }>;

function upperKind(kind: SidebarSectionV2["kind"]): kind is UpperKind {
  return kind === "pinned" || kind === "computers" || kind === "projects";
}

/** Display slots for the authorized owner snapshot. The original, revisioned config remains the writer's input. */
export function projectSidebarV1Config(config: SidebarUiConfigV2) {
  const upper: UpperSection[] = [];
  const seen = new Set<UpperKind>();
  for (const section of config.sections) {
    if (section.kind === "custom") {
      if (!section.hidden) upper.push(section);
    } else if (upperKind(section.kind) && !seen.has(section.kind)) {
      seen.add(section.kind);
      if (!section.hidden) upper.push({ kind: section.kind, collapsed: section.collapsed });
    }
  }
  for (const kind of UPPER_KINDS) if (!seen.has(kind)) upper.push({ kind });

  const lower = config.sections.find(({ kind }) => kind === "scoped-list") ?? config.sections.find(({ kind }) => kind === "live");
  return {
    upper,
    lower: lower?.hidden ? null : { kind: "scoped-list" as const, ...(lower?.collapsed === undefined ? {} : { collapsed: lower.collapsed }) },
    density: config.density,
    spaceMark: config.style.spaceMark,
    split: clampPaneSplit(config.layout.split / 100),
  };
}

export interface SidebarV1CustomFilterItem {
  computerId?: string;
  spaceIds?: readonly string[];
  kind: NonNullable<SidebarCustomSectionFilter["itemKinds"]>[number];
  status: NonNullable<SidebarCustomSectionFilter["statuses"]>[number];
  title: string;
}

/** Apply these display filters to items already scoped to the current authorized source. */
export function matchesSidebarV1CustomFilter(filter: SidebarCustomSectionFilter, item: SidebarV1CustomFilterItem): boolean {
  return (!filter.computerIds || (!!item.computerId && filter.computerIds.includes(item.computerId)))
    && (!filter.spaceIds || (!!item.spaceIds && item.spaceIds.some((id) => filter.spaceIds?.includes(id))))
    && (!filter.itemKinds || filter.itemKinds.includes(item.kind))
    && (!filter.statuses || filter.statuses.includes(item.status))
    && (!filter.titleContains || item.title.toLowerCase().includes(filter.titleContains.toLowerCase()));
}
