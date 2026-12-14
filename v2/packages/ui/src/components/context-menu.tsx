import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { useRef, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";

type ContextAction = {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onSelect: (target: HTMLElement) => void;
  readonly tone?: "default" | "danger";
  readonly shortcut?: string;
};

type ContextMenuProps = {
  readonly actions: readonly ContextAction[];
  readonly children: ReactNode;
};

const ContextMenu = ({ actions, children }: ContextMenuProps) => {
  const target = useRef<HTMLDivElement>(null);
  return (
    <ContextMenuPrimitive.Root>
      <ContextMenuPrimitive.Trigger ref={target} className="min-w-0">
        {children}
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Positioner className="z-50 outline-none">
          <ContextMenuPrimitive.Popup
            className={cn(
              "flex min-w-44 origin-(--transform-origin) flex-col rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            {actions.map((action) => (
              <ContextMenuPrimitive.Item
                key={action.id}
                onClick={() => {
                  const element = target.current;
                  if (element) action.onSelect(element);
                }}
                className={cn(
                  "flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0",
                  action.tone === "danger" ? "text-destructive" : "[&_svg]:text-muted-foreground",
                )}
              >
                {action.icon}
                <span className="min-w-0 flex-1 truncate">{action.label}</span>
                {action.shortcut ? <Kbd className="ml-4">{action.shortcut}</Kbd> : null}
              </ContextMenuPrimitive.Item>
            ))}
          </ContextMenuPrimitive.Popup>
        </ContextMenuPrimitive.Positioner>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
};

export { ContextMenu, type ContextAction };
