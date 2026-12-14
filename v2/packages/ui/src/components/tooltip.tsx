import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";

import { cn } from "../lib/utils";

const TooltipProvider = TooltipPrimitive.Provider;

type TooltipProps = {
  readonly label: ReactNode;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly children: ReactElement;
};

const Tooltip = ({ label, side = "bottom", children }: TooltipProps) => (
  <TooltipPrimitive.Root>
    <TooltipPrimitive.Trigger render={children} />
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={6} className="z-50">
        <TooltipPrimitive.Popup
          className={cn(
            "flex origin-(--transform-origin) items-center gap-1.5 rounded-sm bg-foreground px-2 py-1 text-small text-background",
            "transition-[opacity,transform] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out)",
            "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0 data-instant:duration-0",
          )}
        >
          {label}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>
);

export { Tooltip, TooltipProvider };
