import { ChevronDown, CircleDot, Folder, GitBranch, Layers, Monitor, type LucideIcon } from "lucide-react";
import { Menu, type MenuSection } from "./Menu.js";
import { SIDEBAR_GROUP_BY, type SidebarGroupBy, type SidebarThenBy } from "../model/sidebar-config.js";

const OPTIONS: Record<SidebarGroupBy, { label: string; icon: LucideIcon }> = {
  space: { label: "Space", icon: Layers },
  project: { label: "Project", icon: GitBranch },
  computer: { label: "Computer", icon: Monitor },
  status: { label: "Status", icon: CircleDot },
  folder: { label: "Folder", icon: Folder },
};

export function groupByLabel(value: SidebarGroupBy): string {
  return OPTIONS[value].label;
}

export interface GroupBySwitcherProps {
  value: SidebarGroupBy;
  onChange?: (value: SidebarGroupBy) => void;
  /** Then by: Status (on by default); the Status lens ignores it, so the item is disabled there. */
  thenBy?: SidebarThenBy;
  onThenByChange?: (value: SidebarThenBy) => void;
}

/**
 * Figma 95.1b `3566:282657`, 97.2: "Group by" and a small button with the current lens; its menu checks the current one
 * (Space, Project, Computer, Status, Folder) and offers "Then by: Status" as a checkbox.
 */
export function GroupBySwitcher({ value, onChange, thenBy = "status", onThenByChange }: GroupBySwitcherProps) {
  const sections: MenuSection[] = [
    {
      id: "group-by", label: "Group by", radio: true,
      items: SIDEBAR_GROUP_BY.map((id) => ({ id, label: OPTIONS[id].label, icon: OPTIONS[id].icon, checked: id === value, onSelect: () => onChange?.(id) })),
    },
    {
      id: "then-by",
      items: [{
        id: "then-by-status", label: "Then by: Status", checked: thenBy === "status", disabled: value === "status" || !onThenByChange,
        onSelect: () => onThenByChange?.(thenBy === "status" ? "none" : "status"),
      }],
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
