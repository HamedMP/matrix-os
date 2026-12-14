import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type { ReactElement, ReactNode } from "react";

import { cn } from "../lib/utils";

type PopoverProps = {
  readonly trigger: ReactElement;
  readonly title: string;
  readonly children: ReactNode;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
};

const Popover = ({ trigger, title, children, side = "bottom", align = "start" }: PopoverProps) => (
  <PopoverPrimitive.Root>
    <PopoverPrimitive.Trigger render={trigger} />
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner side={side} align={align} sideOffset={6} className="z-50 outline-none">
        <PopoverPrimitive.Popup
          className={cn(
            "flex w-64 origin-(--transform-origin) flex-col gap-3 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-md outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
          )}
        >
          <PopoverPrimitive.Title className="text-small font-medium text-muted-foreground">
            {title}
          </PopoverPrimitive.Title>
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  </PopoverPrimitive.Root>
);

export { Popover };
