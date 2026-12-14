import { Menu } from "@base-ui/react/menu";
import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { Button } from "./button";
import { Kbd } from "./kbd";

export type AppAction = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly run: () => void;
  readonly danger?: boolean;
};

export const AppActionMenu = ({ name, actions }: { readonly name: string; readonly actions: readonly AppAction[] }) => (
  <Menu.Root modal={false}>
    <Menu.Trigger
      aria-label={`Actions for ${name}`}
      title={`Actions for ${name} · ↵`}
      render={<Button variant="ghost" size="icon-sm" />}
    >
      <Ellipsis />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50">
        <Menu.Popup className="w-64 rounded-lg border border-border bg-popover p-1 text-body text-popover-foreground shadow-md outline-none">
          {actions.map((action) => (
            <Menu.Item
              key={action.label}
              onClick={action.run}
              className={cn(
                "flex h-row items-center gap-2 rounded-sm px-2 outline-none data-highlighted:bg-accent [&_svg]:size-4",
                action.danger && "text-destructive",
              )}
            >
              {action.icon}
              <span className="min-w-0 flex-1 truncate">{action.label}</span>
              <Kbd>↵</Kbd>
            </Menu.Item>
          ))}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);
