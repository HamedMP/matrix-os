import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { useRef } from "react";

import { cn } from "../lib/utils";
import { buttonVariants } from "./button";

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
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-(--duration-menu-in) ease-menu-in data-ending-style:opacity-0 data-ending-style:duration-(--duration-menu-out) data-starting-style:opacity-0" />
        <AlertDialogPrimitive.Popup
          initialFocus={cancel}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex w-100 max-w-[calc(100vw-2rem)] -translate-1/2 flex-col gap-2 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-[0_24px_64px_var(--shadow-window),0_2px_4px_var(--shadow-contact)] outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "data-ending-style:scale-[0.975] data-ending-style:opacity-0 data-starting-style:scale-[0.975] data-starting-style:opacity-0",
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
            </AlertDialogPrimitive.Close>
            <AlertDialogPrimitive.Close
              onClick={onConfirm}
              className={cn(
                buttonVariants({ variant: "primary", size: "md" }),
                "bg-destructive text-primary-foreground hover:bg-destructive/90",
              )}
            >
              {confirmLabel}
            </AlertDialogPrimitive.Close>
          </div>
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
};

export { AlertDialog };
