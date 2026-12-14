import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../lib/utils";

type QuickLookProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly hint?: string;
  readonly actions?: ReactNode;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly children: ReactNode;
};

const QuickLook = ({ open, onOpenChange, title, hint, actions, onKeyDown, children }: QuickLookProps) => {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Popup
          ref={popup}
          initialFocus={popup}
          onKeyDown={onKeyDown}
          className={cn(
            "fixed top-1/2 left-1/2 z-40 flex h-150 max-h-[calc(100dvh-4rem)] w-140 max-w-[calc(100vw-2rem)] -translate-1/2 flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-[0_24px_64px_var(--shadow-window),0_2px_4px_var(--shadow-contact)] outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out)",
            "data-ending-style:scale-[0.975] data-ending-style:opacity-0 data-starting-style:scale-[0.975] data-starting-style:opacity-0",
          )}
        >
          <header className="flex h-10.5 shrink-0 items-center gap-2 border-b border-border px-3">
            <DialogPrimitive.Title className="min-w-0 truncate text-body font-medium">{title}</DialogPrimitive.Title>
            {hint === undefined ? null : <span className="shrink-0 text-small text-muted-foreground">{hint}</span>}
            <span className="flex-1" />
            {actions}
            <DialogPrimitive.Close
              aria-label="Close"
              className="relative grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" />
            </DialogPrimitive.Close>
          </header>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted">{children}</div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

export { QuickLook };
