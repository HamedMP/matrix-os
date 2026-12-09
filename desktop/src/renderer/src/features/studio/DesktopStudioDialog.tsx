import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Dialog } from "../../design/primitives";

export interface DesktopStudioDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
}

/**
 * Electron's Studio dialog host (requests/ws15-to-ws3-compatibility-advisory.md): the shared Studio dialog
 * content (title, description, body, footer; Figma Dialog `3032:415`) on the existing Desktop Radix dialog, so
 * there is one modal and one focus trap. The native titlebar stays draggable (`preserveTitlebar`), focus stays
 * inside while open, and on dismissal focus returns to the element that had it before (an open terminal), not
 * to <body> or the dialog's trigger.
 */
export function DesktopStudioDialog({ open, onClose, title, description, children, footer, width = 520 }: DesktopStudioDialogProps) {
  const returnTo = useRef<HTMLElement | null>(null);
  // Runs before Radix moves focus into the dialog (its focus scope mounts in a later effect).
  useLayoutEffect(() => {
    if (!open) return;
    const current = document.activeElement;
    returnTo.current = current instanceof HTMLElement && current !== document.body ? current : null;
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      width={width}
      placement="center"
      preserveTitlebar
      onCloseAutoFocus={(event) => {
        const target = returnTo.current;
        returnTo.current = null;
        if (!target?.isConnected) return;
        event.preventDefault();
        target.focus({ preventScroll: true });
      }}
    >
      <div className="st-desktop-dialog" data-studio-dialog="">
        {/* The accessible title is the primitive's RadixDialog.Title; this is its visible twin. */}
        <p className="st-dialog-title" aria-hidden="true">{title}</p>
        {description ? <p className="st-dialog-desc">{description}</p> : null}
        {children}
        {footer ? <div className="st-dialog-footer">{footer}</div> : null}
      </div>
    </Dialog>
  );
}
