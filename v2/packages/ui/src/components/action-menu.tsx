import { Menu } from "@base-ui/react/menu";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { buttonVariants } from "./button";

type Action = { readonly id: string; readonly label: string; readonly icon: ReactNode; readonly onSelect: () => void };

type ActionMenuProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly heading: string;
  readonly actions: readonly Action[];
  readonly empty: string;
};

const ActionMenu = ({ label, icon, heading, actions, empty }: ActionMenuProps) => (
  <Menu.Root>
    <Menu.Trigger className={cn(buttonVariants({ variant: "secondary", size: "md" }), "data-popup-open:bg-accent")}>
      {icon}
      {label}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50 outline-none">
        <Menu.Popup
          className={cn(
            "flex max-h-(--available-height) w-64 origin-(--transform-origin) flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
          )}
        >
          <Menu.Group>
            <Menu.GroupLabel className="px-2 py-1 text-caption text-muted-foreground">{heading}</Menu.GroupLabel>
            {actions.length === 0 ? (
              <p className="px-2 py-1.5 text-small text-muted-foreground">{empty}</p>
            ) : (
              actions.map((action) => (
                <Menu.Item
                  key={action.id}
                  onClick={action.onSelect}
                  className="flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                >
                  {action.icon}
                  <span className="min-w-0 flex-1 truncate">{action.label}</span>
                </Menu.Item>
              ))
            )}
          </Menu.Group>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);

export { ActionMenu };
