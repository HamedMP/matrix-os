import { ChevronDown, CircleDot, Folder, GitBranch, Layers, Monitor, type LucideIcon } from "lucide-react";
import { Menu, type MenuSection } from "./Menu.js";
import { SIDEBAR_GROUP_BY, SIDEBAR_THEN_BY, sidebarLens, type SidebarGroupBy, type SidebarThenBy } from "../model/sidebar-config.js";

const OPTIONS: Record<(typeof SIDEBAR_GROUP_BY)[number], { label: string; icon: LucideIcon }> = {
  space: { label: "Space", icon: Layers },
  // Hamed 14:4x: a project is its folder; the Project lens groups by folder.
  project: { label: "Project", icon: GitBranch },
  computer: { label: "Computer", icon: Monitor },
  status: { label: "Status", icon: CircleDot },
};

const THEN_BY: Record<SidebarThenBy, { label: string; icon?: LucideIcon }> = {
  status: { label: "Status", icon: CircleDot },
  folder: { label: "Folder", icon: Folder },
  none: { label: "Nothing" },
};

export function groupByLabel(value: SidebarGroupBy): string {
  return OPTIONS[sidebarLens(value)].label;
}

export interface GroupBySwitcherProps {
  value: SidebarGroupBy;
  onChange?: (value: SidebarGroupBy) => void;
  /** Then by (Status by default); the Status lens ignores it, so its choices are disabled there. */
  thenBy?: SidebarThenBy;
  onThenByChange?: (value: SidebarThenBy) => void;
}

/**
 * Figma 95.1b `3566:282657`, 97.2 `3617:2`: "Group by" and a small button with the current lens; its menu checks the
 * current lens (Space, Project, Computer, Status) and the current "Then by" (Status, Folder, Nothing). A persisted
 * `folder` lens reads as Project. The segmented-control look (99) is slice 3.
 */
export function GroupBySwitcher({ value, onChange, thenBy = "status", onThenByChange }: GroupBySwitcherProps) {
  const lens = sidebarLens(value);
  const sections: MenuSection[] = [
    {
      id: "group-by", label: "Group by", radio: true,
      items: SIDEBAR_GROUP_BY.map((id) => ({ id, label: OPTIONS[id].label, icon: OPTIONS[id].icon, checked: id === lens, onSelect: () => onChange?.(id) })),
    },
    {
      id: "then-by", label: "Then by", radio: true,
      items: SIDEBAR_THEN_BY.map((id) => ({
        id: `then-by-${id}`, label: THEN_BY[id].label, icon: THEN_BY[id].icon, checked: id === thenBy, disabled: lens === "status" || !onThenByChange,
        onSelect: () => onThenByChange?.(id),
      })),
    },
  ];
  return (
    <div className="st-group-by">
      <span className="st-group-by-label" aria-hidden>Group by</span>
      <Menu sections={sections} label="Group by" trigger={
        <button type="button" className="st-group-by-trigger" aria-label={`Group by: ${groupByLabel(value)}`}>
          <span>{groupByLabel(value)}</span>
          <ChevronDown aria-hidden strokeWidth={1.75} />
        </button>
      } />
    </div>
  );
}
