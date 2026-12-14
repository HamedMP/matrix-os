import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { useRef, useState, type KeyboardEvent } from "react";

import { centeredOriginStyle, type OriginStyle } from "../lib/interaction-origin";

import { cn } from "../lib/utils";
import { buttonVariants } from "./button";
import { Kbd } from "./kbd";

type AlertDialogProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly cancelLabel?: string;
};

const AlertDialog = ({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  cancelLabel = "Cancel",
}: AlertDialogProps) => {
  const cancel = useRef<HTMLButtonElement>(null);
  const [wasOpen, setWasOpen] = useState(open);
  const [origin, setOrigin] = useState<OriginStyle>({});
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOrigin(centeredOriginStyle());
  }
  const confirmWithKeys = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    onConfirm();
    onOpenChange(false);
  };
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-(--duration-menu-in) ease-menu-in data-ending-style:opacity-0 data-ending-style:duration-(--duration-menu-out) data-starting-style:opacity-0" />
        <AlertDialogPrimitive.Popup
          initialFocus={cancel}
          style={origin}
          onKeyDown={confirmWithKeys}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex w-100 max-w-[calc(100vw-2rem)] -translate-1/2 flex-col gap-2 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-[0_24px_64px_var(--shadow-window),0_2px_4px_var(--shadow-contact)] outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "origin-[calc(50%+var(--origin-dx,0px))_calc(50%+var(--origin-dy,0px))] data-ending-style:scale-90 data-ending-style:opacity-0 data-starting-style:scale-90 data-starting-style:opacity-0",
          )}
        >
          <AlertDialogPrimitive.Title className="text-heading text-balance break-words">
            {title}
          </AlertDialogPrimitive.Title>
          <AlertDialogPrimitive.Description className="text-body text-pretty text-muted-foreground">
            {description}
          </AlertDialogPrimitive.Description>
          <div className="mt-3 flex justify-end gap-2">
            <AlertDialogPrimitive.Close
              ref={cancel}
              className={cn(buttonVariants({ variant: "secondary", size: "md" }))}
            >
              {cancelLabel}
              <Kbd>Esc</Kbd>
            </AlertDialogPrimitive.Close>
            <AlertDialogPrimitive.Close
              onClick={onConfirm}
              className={cn(
                buttonVariants({ variant: "primary", size: "md" }),
                "bg-destructive text-primary-foreground hover:bg-destructive/90",
              )}
            >
              {confirmLabel}
              <Kbd className="border-primary-foreground/30 text-primary-foreground/80">⌘↵</Kbd>
            </AlertDialogPrimitive.Close>
          </div>
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
};

export { AlertDialog };
