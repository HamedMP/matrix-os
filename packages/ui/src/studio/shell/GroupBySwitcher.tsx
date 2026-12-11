import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { CircleDot, Folder, GitBranch, Layers, ListFilter, Monitor, type LucideIcon } from "lucide-react";
import { Menu, type MenuSection } from "./Menu.js";
import { SIDEBAR_GROUP_BY, SIDEBAR_THEN_BY, sidebarLens, type SidebarGroupBy, type SidebarThenBy } from "../model/sidebar-config.js";
import { SIDEBAR_STATUS_SHELVES } from "../model/sidebar-shelves.js";

const OPTIONS: Record<(typeof SIDEBAR_GROUP_BY)[number], { label: string; icon: LucideIcon }> = {
  workspace: { label: "Workspace", icon: Folder },
  space: { label: "Space", icon: Layers },
  // Hamed 14:4x: a project is its folder; the Project lens groups by folder.
  project: { label: "Project", icon: GitBranch },
  computer: { label: "Computer", icon: Monitor },
  status: { label: "Status", icon: CircleDot },
};

const THEN_BY: Record<SidebarThenBy, { label: string; subtitle?: string }> = {
  // Figma 97.2: "Status" is subtitled with the shelves it adds, in their order.
  status: { label: "Status", subtitle: SIDEBAR_STATUS_SHELVES.map((shelf) => shelf.label).join(" · ") },
  folder: { label: "Folder" },
  none: { label: "Nothing" },
};

export function groupByLabel(value: SidebarGroupBy): string {
  return OPTIONS[sidebarLens(value)].label;
}

export interface GroupBySwitcherProps {
  value: SidebarGroupBy;
  onChange?: (value: SidebarGroupBy) => void;
  /** Lenses supported by the host. Include the current lens. */
  groupByOptions?: readonly (typeof SIDEBAR_GROUP_BY)[number][];
  /** Then by is optional. The Status lens ignores it. */
  thenBy?: SidebarThenBy;
  onThenByChange?: (value: SidebarThenBy) => void;
}

/** Arrow keys move and choose (selection follows focus), wrapping; Home and End jump. */
const STEP: Record<string, number | "first" | "last"> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: "first", End: "last" };

/**
 * Slice 3 (Figma 97.2 `3617:2`, 99): the lens switch is a segmented control of four text radios (Space · Project ·
 * Computer · Status; the current one raised) with a square filter button at its right. The button opens the shared Menu:
 * "Group by" (the same four) and "Then by" (Status, subtitled with its shelves · Folder · Nothing), off in the Status
 * lens. A persisted `folder` lens reads as Project.
 */
export function GroupBySwitcher({ value, onChange, groupByOptions = SIDEBAR_GROUP_BY, thenBy = "none", onThenByChange }: GroupBySwitcherProps) {
  const lens = sidebarLens(value);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusTrigger = useRef(false);
  useLayoutEffect(() => {
    if (lens !== "workspace" || !focusTrigger.current) return;
    focusTrigger.current = false;
    // The host can apply the change asynchronously. Keep focus if the user moved it elsewhere while waiting.
    if (!document.activeElement || document.activeElement === document.body) trigger.current?.focus();
  }, [lens]);
  const changeFromRadio = (next: SidebarGroupBy) => {
    focusTrigger.current = next === "workspace";
    onChange?.(next);
  };
  const tabStop = Math.max(0, groupByOptions.indexOf(lens));
  const thenByOff = lens === "status" || !onThenByChange;
  const sections: MenuSection[] = [
    {
      id: "group-by", label: "Group by", radio: true,
      items: groupByOptions.map((id) => ({ id, label: OPTIONS[id].label, icon: OPTIONS[id].icon, checked: id === lens, onSelect: () => onChange?.(id) })),
    },
    {
      id: "then-by", label: "Then by", radio: true,
      items: SIDEBAR_THEN_BY.map((id) => ({
        id: `then-by-${id}`, label: THEN_BY[id].label, ...(THEN_BY[id].subtitle ? { subtitle: THEN_BY[id].subtitle } : {}),
        checked: id === thenBy, disabled: thenByOff, onSelect: () => onThenByChange?.(id),
      })),
    },
  ];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const count = groupByOptions.length;
    const next = step === "first" ? 0 : step === "last" ? count - 1 : (index + step + count) % count;
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
    changeFromRadio(groupByOptions[next]!);
  };
  return (
    <div className="st-group-by">
      {lens === "workspace" ? null : <div className="st-lens-switch" role="radiogroup" aria-label="Group by">
        {groupByOptions.map((id, index) => (
          <button key={id} type="button" role="radio" className="st-lens-option" aria-checked={id === lens} tabIndex={index === tabStop ? 0 : -1}
            onClick={() => { if (id !== lens) changeFromRadio(id); }} onKeyDown={(event) => onKeyDown(event, index)}>
            {OPTIONS[id].label}
          </button>
        ))}
      </div>}
      <Menu sections={sections} label="Group by and Then by" align="end" trigger={
        <button ref={trigger} type="button" className="st-lens-filter" aria-label="Group by and Then by" data-then-by-off={thenByOff ? "true" : undefined}
          data-workspace-trigger={lens === "workspace" ? "true" : undefined}>
          {lens === "workspace" ? <span>Group by</span> : null}
          <ListFilter aria-hidden strokeWidth={1.75} />
        </button>
      } />
    </div>
  );
}
