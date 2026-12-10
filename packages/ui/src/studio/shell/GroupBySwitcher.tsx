import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Folder, GitBranch, Layers, Monitor, type LucideIcon } from "lucide-react";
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
  return (
    <div className="st-group-by">
      <span className="st-group-by-label" aria-hidden>Group by</span>
      <DropdownPrimitive.Root modal={false}>
        <DropdownPrimitive.Trigger asChild>
          <button type="button" className="st-group-by-trigger" aria-label={`Group by: ${groupByLabel(value)}`}>
            <span>{groupByLabel(value)}</span>
            <ChevronDown aria-hidden strokeWidth={1.75} />
          </button>
        </DropdownPrimitive.Trigger>
        <DropdownPrimitive.Portal>
          <DropdownPrimitive.Content className="st-root st-menu" aria-label="Group by" align="start" sideOffset={4} collisionPadding={8}>
            <DropdownPrimitive.RadioGroup value={value} onValueChange={(next) => { if ((SIDEBAR_GROUP_BY as readonly string[]).includes(next)) onChange?.(next as SidebarGroupBy); }}>
              {SIDEBAR_GROUP_BY.map((id) => {
                const { label, icon: Icon } = OPTIONS[id];
                return (
                  <DropdownPrimitive.RadioItem key={id} value={id} className="st-menu-item" aria-label={label}>
                    <Icon aria-hidden strokeWidth={1.75} />
                    <span className="st-menu-item-label">{label}</span>
                    <DropdownPrimitive.ItemIndicator className="st-menu-item-check"><Check aria-hidden strokeWidth={1.75} /></DropdownPrimitive.ItemIndicator>
                  </DropdownPrimitive.RadioItem>
                );
              })}
            </DropdownPrimitive.RadioGroup>
          </DropdownPrimitive.Content>
        </DropdownPrimitive.Portal>
      </DropdownPrimitive.Root>
    </div>
  );
}
