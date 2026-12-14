import { Menu } from "@base-ui/react/menu";
import { Plus, X } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";
import { Tooltip } from "./tooltip";

type PanelTab = { readonly id: string; readonly icon: ReactNode; readonly label: string };

type PanelAddItem = {
  readonly id: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly shortcut: string;
  readonly description?: string;
  readonly disabled?: string;
  readonly badge?: string;
};

type PanelTabsProps = {
  readonly label: string;
  readonly tabs: readonly PanelTab[];
  readonly activeId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onClose: (id: string) => void;
  readonly addItems: readonly PanelAddItem[];
  readonly onAdd: (id: string) => void;
  readonly actions?: ReactNode;
};

const AddMenu = ({ items, onAdd }: { items: readonly PanelAddItem[]; onAdd: (id: string) => void }) => {
  const [open, setOpen] = useState(false);
  const pick = (id: string) => {
    setOpen(false);
    onAdd(id);
  };
  const letter = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1) return;
    const item = items.find((candidate) => candidate.shortcut.toLowerCase() === event.key.toLowerCase());
    if (!item || item.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    pick(item.id);
  };
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Add to panel">
        <Menu.Trigger
          aria-label="Add to panel"
          className="relative grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent [&_svg]:size-4"
        >
          <Plus />
        </Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start" sideOffset={4} className="z-50 outline-none">
          <Menu.Popup
            onKeyDown={letter}
            className={cn(
              "flex w-60 origin-(--transform-origin) flex-col rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            {items.map((item) => (
              <Menu.Item
                key={item.id}
                disabled={item.disabled !== undefined}
                onClick={() => pick(item.id)}
                title={item.disabled ?? item.description}
                className="flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-disabled:text-faint-foreground data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
              >
                {item.icon}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.disabled ? (
                  item.badge ? (
                    <span className="text-caption text-faint-foreground">{item.badge}</span>
                  ) : null
                ) : (
                  <Kbd aria-hidden="true">{item.shortcut}</Kbd>
                )}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

const PanelTabs = ({ label, tabs, activeId, onSelect, onClose, addItems, onAdd, actions }: PanelTabsProps) => (
  <div className="flex h-9.5 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-1.5">
    <div role="tablist" aria-label={label} className="flex min-w-0 items-center gap-0.5 overflow-hidden">
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            className={cn(
              "group/tab flex h-6.5 max-w-44 min-w-20 shrink items-center rounded-md text-small",
              active ? "bg-sidebar-hover text-foreground" : "text-muted-foreground hover:bg-accent",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelect(tab.id)}
              className="flex h-full min-w-0 items-center gap-1.5 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0"
            >
              {tab.icon}
              <span className="truncate">{tab.label}</span>
            </button>
            <button
              type="button"
              aria-label={`Close ${tab.label}`}
              onClick={() => onClose(tab.id)}
              className={cn(
                "mr-1 size-4 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-sidebar-selected hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3",
                active ? "grid" : "hidden group-hover/tab:grid",
              )}
            >
              <X />
            </button>
          </div>
        );
      })}
    </div>
    <AddMenu items={addItems} onAdd={onAdd} />
    <span className="flex-1" />
    {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
  </div>
);

export { PanelTabs, type PanelAddItem, type PanelTab };
