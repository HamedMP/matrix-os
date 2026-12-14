import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { X } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { cn } from "../lib/utils";

type Anchor = Element | { readonly getBoundingClientRect: () => DOMRect };

type SheetPopoverProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchor: Anchor | null;
  readonly title: string;
  readonly children: ReactNode;
  readonly initialFocus?: RefObject<HTMLElement | null>;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  readonly width?: "sm" | "md";
};

const SheetPopover = ({
  open,
  onOpenChange,
  anchor,
  title,
  children,
  initialFocus,
  side = "bottom",
  align = "start",
  width = "sm",
}: SheetPopoverProps) => (
  <PopoverPrimitive.Root open={open} onOpenChange={(next) => onOpenChange(next)} modal>
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={6}
        collisionPadding={12}
        className="z-50 outline-none"
      >
        <PopoverPrimitive.Popup
          {...(initialFocus ? { initialFocus } : {})}
          className={cn(
            "flex max-w-[calc(100vw-1.5rem)] origin-(--transform-origin) flex-col gap-3.5 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            width === "md" ? "w-94" : "w-80",
          )}
        >
          <header className="-my-1 flex items-center gap-2">
            <PopoverPrimitive.Title className="min-w-0 flex-1 truncate text-heading">{title}</PopoverPrimitive.Title>
            <PopoverPrimitive.Close
              aria-label="Close"
              className="relative -mr-1 grid size-6 place-items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-1 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" />
            </PopoverPrimitive.Close>
          </header>
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  </PopoverPrimitive.Root>
);

type SheetFooterProps = { readonly children: ReactNode };

const SheetFooter = ({ children }: SheetFooterProps) => (
  <footer className="-mx-4 mt-0.5 flex justify-end gap-2 border-t border-border px-4 pt-3">{children}</footer>
);

export { SheetFooter, SheetPopover, type Anchor };
