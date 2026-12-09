import { Search } from "lucide-react";
import { useMemo, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "../foundations/icons";
import { MenuItem, MenuLabel, Popover } from "./popover";
import { SegmentedControl } from "./form";

export interface ModelRoute {
  id: string;
  label: string;
  mark: ReactNode;
  /** Right-hand note: "Included", "Credit", "Max", or why it is unavailable ("Sign in to use"). */
  note?: string;
  /** Unavailable routes stay visible but disabled, with the reason as `note`. */
  disabled?: boolean;
}

export interface ModelGroup {
  /** Access source: "Matrix AI", "Claude · your account" ... */
  label: string;
  routes: ReadonlyArray<ModelRoute>;
}

/**
 * Studio/Model menu (3034:399): search, grouped by access source (Matrix AI, own accounts),
 * effort segmented at the bottom. Unavailable routes stay visible but disabled with a reason.
 */
export function ModelMenu<E extends string>({ anchor, open, onClose, groups, selected, onSelect, effort, efforts, onEffort }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  groups: ReadonlyArray<ModelGroup>;
  selected: string;
  onSelect(routeId: string): void;
  effort?: E;
  efforts?: ReadonlyArray<{ value: E; label: string }>;
  onEffort?(next: E): void;
}) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((group) => ({ ...group, routes: group.routes.filter((route) => `${route.label} ${group.label}`.toLowerCase().includes(q)) }))
      .filter((group) => group.routes.length > 0);
  }, [groups, query]);
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} label="Choose a model" role="menu" width={300} side="top" align="end" className="p-1">
      <label className="-mx-1 -mt-1 mb-0.5 flex h-8 items-center gap-2 border-b border-border-default px-3 text-text-muted">
        <Icon icon={Search} size={14} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search models"
          aria-label="Search models"
          className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint focus-visible:outline-none"
        />
      </label>
      <div className="max-h-[320px] overflow-auto">
        {visible.length === 0 ? <div className="type-small px-2 py-3 text-text-muted">No models match.</div> : null}
        {visible.map((group) => (
          <div key={group.label} role="group" aria-label={group.label}>
            <div className="pt-1">
              <MenuLabel>{group.label}</MenuLabel>
            </div>
            {group.routes.map((route) => (
              <MenuItem
                key={route.id}
                role="menuitemradio"
                checked={route.id === selected}
                disabled={route.disabled}
                lead={route.mark}
                className="h-[30px]"
                trail={route.note ? <span className="type-caption shrink-0 text-text-faint">{route.note}</span> : undefined}
                onSelect={() => {
                  onSelect(route.id);
                  onClose();
                }}
              >
                {route.label}
              </MenuItem>
            ))}
          </div>
        ))}
      </div>
      {efforts && effort && onEffort ? (
        <div className="-mx-1 -mb-1 mt-1 flex items-center gap-2 border-t border-border-default px-3 pt-2 pb-2">
          <span className="type-small flex-1 text-text-muted">Effort</span>
          <SegmentedControl value={effort} options={efforts} onChange={onEffort} label="Effort" />
        </div>
      ) : null}
    </Popover>
  );
}
