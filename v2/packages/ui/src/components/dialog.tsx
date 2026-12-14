import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type DialogProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly children: ReactNode;
  readonly width?: "md" | "lg";
};

const Dialog = ({ open, onOpenChange, title, children, width = "md" }: DialogProps) => (
  <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop className="fixed inset-0 bg-scrim transition-opacity duration-(--duration-menu-in) ease-menu-in data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <DialogPrimitive.Popup
        className={cn(
          "fixed top-1/2 left-1/2 flex max-h-[80dvh] -translate-1/2 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-md outline-none",
          "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out)",
          "data-ending-style:scale-[0.975] data-ending-style:opacity-0 data-starting-style:scale-[0.975] data-starting-style:opacity-0",
          width === "lg" ? "w-160" : "w-120",
        )}
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <DialogPrimitive.Title className="flex-1 text-heading">{title}</DialogPrimitive.Title>
          <DialogPrimitive.Close
            aria-label="Close"
            className="relative grid size-6 place-items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        </header>
        <div className="min-h-0 overflow-y-auto p-4">{children}</div>
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
);

export { Dialog };
