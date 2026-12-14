import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import type { MouseEvent, ReactNode } from "react";

import { cn } from "../lib/utils";

type FileMenuItem = {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
  readonly shortcut?: string;
  readonly tone?: "default" | "danger";
  readonly disabled?: boolean;
};

type FileContextMenuProps = {
  readonly groups: readonly (readonly FileMenuItem[])[];
  readonly onTarget: (event: MouseEvent<HTMLDivElement>) => void;
  readonly children: ReactNode;
};

const FileContextMenu = ({ groups, onTarget, children }: FileContextMenuProps) => {
  const visible = groups.filter((group) => group.length > 0);
  return (
    <ContextMenuPrimitive.Root>
      <ContextMenuPrimitive.Trigger
        onContextMenuCapture={onTarget}
        className="flex min-h-0 min-w-0 flex-1 outline-none"
      >
        {children}
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Positioner className="z-50 outline-none">
          <ContextMenuPrimitive.Popup
            className={cn(
              "flex min-w-60 origin-(--transform-origin) flex-col rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            {visible.map((group, index) => (
              <ContextMenuPrimitive.Group key={group[0]?.id ?? index} className="flex flex-col">
                {index > 0 ? <ContextMenuPrimitive.Separator className="mx-1.5 my-1 h-px bg-border" /> : null}
                {group.map((item) => (
                  <ContextMenuPrimitive.Item
                    key={item.id}
                    disabled={item.disabled ?? false}
                    onClick={item.onSelect}
                    className={cn(
                      "flex h-7.5 cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-disabled:opacity-50 data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0",
                      item.tone === "danger" ? "text-destructive" : "[&_svg]:text-muted-foreground",
                    )}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.shortcut ? (
                      <kbd className="font-sans text-caption text-faint-foreground">{item.shortcut}</kbd>
                    ) : null}
                  </ContextMenuPrimitive.Item>
                ))}
              </ContextMenuPrimitive.Group>
            ))}
          </ContextMenuPrimitive.Popup>
        </ContextMenuPrimitive.Positioner>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
};

export { FileContextMenu, type FileMenuItem };
