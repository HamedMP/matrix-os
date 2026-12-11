import type { KeyboardEvent } from "react";
import { ListFilter, Plus } from "lucide-react";
import { IconButton } from "../primitives/IconButton.js";
import { Menu, type MenuSection } from "./Menu.js";
import { groupByLabel, SIDEBAR_GROUP_BY, SIDEBAR_THEN_BY, sidebarLens, type SidebarGroupBy, type SidebarThenBy } from "../model/sidebar-config.js";
import { SIDEBAR_STATUS_SHELVES } from "../model/sidebar-shelves.js";

const THEN_BY: Record<SidebarThenBy, { label: string; subtitle?: string }> = {
  // Figma 97.2: "Status" is subtitled with the shelves it adds, in their order.
  status: { label: "Status", subtitle: SIDEBAR_STATUS_SHELVES.map((shelf) => shelf.label).join(" · ") },
  folder: { label: "Folder" },
  none: { label: "Nothing" },
};

export interface GroupBySwitcherProps {
  value: SidebarGroupBy;
  onChange?: (value: SidebarGroupBy) => void;
  /** Lenses supported by the host. Include the current lens. */
  groupByOptions?: readonly (typeof SIDEBAR_GROUP_BY)[number][];
  /** Then by is optional. The Status lens ignores it. */
  thenBy?: SidebarThenBy;
  onThenByChange?: (value: SidebarThenBy) => void;
  onNewSpace?: (restoreFocus: () => void) => void;
}

/** Arrow keys move and choose (selection follows focus), wrapping; Home and End jump. */
const STEP: Record<string, number | "first" | "last"> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: "first", End: "last" };

/**
 * Slice 3 (Figma 97.2 `3617:2`, 99): the lens switch is a segmented control of four text radios (Space · Project ·
 * Computer · Status). The adjacent menu holds the additional grouping options.
 */
export function GroupBySwitcher({ value, onChange, groupByOptions = SIDEBAR_GROUP_BY, thenBy = "none", onThenByChange, onNewSpace }: GroupBySwitcherProps) {
  const workspace = groupByOptions.includes("workspace");
  const visible = workspace ? groupByOptions.filter((option) => option !== "space") : groupByOptions;
  const lens = workspace && value === "space" ? "workspace" : sidebarLens(value);
  const tabStop = Math.max(0, visible.indexOf(lens));
  const thenByOff = lens === "status" || !onThenByChange;
  const sections: MenuSection[] = [
    {
      id: "then-by", label: "Then by", radio: true,
      items: SIDEBAR_THEN_BY.map((id) => ({
        id: `then-by-${id}`, label: THEN_BY[id].label, ...(THEN_BY[id].subtitle ? { subtitle: THEN_BY[id].subtitle } : {}),
        checked: id === thenBy, disabled: thenByOff, onSelect: () => onThenByChange?.(id),
      })),
    },
  ];
  if (lens === "workspace" && groupByOptions.includes("space")) {
    sections.push({ id: "layout", label: "Layout", radio: true, items: [
      { id: "terminal-workspaces", label: "Terminal workspaces", checked: value === "workspace", onSelect: () => onChange?.("workspace") },
      { id: "spaces-and-projects", label: "Spaces and projects", checked: value === "space", onSelect: () => onChange?.("space") },
    ] });
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const count = visible.length;
    const next = step === "first" ? 0 : step === "last" ? count - 1 : (index + step + count) % count;
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
    const option = visible[next];
    if (option && option !== lens) onChange?.(option);
  };
  return (
    <div className="st-group-by">
      <div className="st-lens-switch" role="radiogroup" aria-label="Group by">
        {visible.map((id, index) => (
          <button key={id} type="button" role="radio" className="st-lens-option" aria-checked={id === lens} tabIndex={index === tabStop ? 0 : -1}
            onClick={() => { if (id !== lens) onChange?.(id); }} onKeyDown={(event) => onKeyDown(event, index)}>
            {groupByLabel(id)}
          </button>
        ))}
      </div>
      {onNewSpace ? <IconButton icon={Plus} label="New space" onClick={(event) => {
        const trigger = event.currentTarget;
        onNewSpace(() => trigger.focus());
      }} /> : null}
      <Menu sections={sections} label="Group by and Then by" align="end" trigger={
        <button type="button" className="st-lens-filter" aria-label="Group by and Then by" data-then-by-off={thenByOff ? "true" : undefined}>
          <ListFilter aria-hidden strokeWidth={1.75} />
        </button>
      } />
    </div>
  );
}
