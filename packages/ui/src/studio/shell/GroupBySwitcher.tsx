import { ChevronDown, Folder, GitBranch, Layers, Monitor, type LucideIcon } from "lucide-react";
import { Menu, type MenuSection } from "./Menu.js";
import { SIDEBAR_GROUP_BY, type SidebarGroupBy } from "../model/sidebar-config.js";

const OPTIONS: Record<SidebarGroupBy, { label: string; icon: LucideIcon }> = {
  space: { label: "Space", icon: Layers },
  computer: { label: "Computer", icon: Monitor },
  project: { label: "Project", icon: GitBranch },
  folder: { label: "Folder", icon: Folder },
};

export function groupByLabel(value: SidebarGroupBy): string {
  return OPTIONS[value].label;
}

export interface GroupBySwitcherProps {
  value: SidebarGroupBy;
  onChange?: (value: SidebarGroupBy) => void;
}

/** Figma 95.1b `3566:282657`: "Group by" and a small button with the current grouping; its menu checks the current one. */
export function GroupBySwitcher({ value, onChange }: GroupBySwitcherProps) {
  const sections: MenuSection[] = [{
    id: "group-by", label: "Group by", radio: true,
    items: SIDEBAR_GROUP_BY.map((id) => ({ id, label: OPTIONS[id].label, icon: OPTIONS[id].icon, checked: id === value, onSelect: () => onChange?.(id) })),
  }];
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
