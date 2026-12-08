import type { ReactNode } from "react";
import { Dialog } from "../../Dialog.js";

export interface StudioDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}

/** Figma Dialog `3032:415` on the shared native `<dialog>` (focus trap, Escape, scrim). */
export function StudioDialog({ open, onClose, title, description, children, footer }: StudioDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} tone="studio" aria-label={title}>
      <h2 className="st-dialog-title">{title}</h2>
      {description ? <p className="st-dialog-desc">{description}</p> : null}
      {children}
      {footer ? <div className="st-dialog-footer">{footer}</div> : null}
    </Dialog>
  );
}
