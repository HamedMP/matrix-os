import { useGettingStartedBlocker } from "./getting-started-visibility.js";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn.js";

export interface DialogProps extends HTMLAttributes<HTMLDivElement> {
  open: boolean;
  onClose: () => void;
  children?: ReactNode;
  /** Position an individual modal without changing the content surface. */
  overlayStyle?: React.CSSProperties;
  /** Confine the visual backdrop and centering to an app, retaining native modal focus handling. */
  boundary?: HTMLElement | null;
  /** "studio": the Figma 03 Dialog `3032:415` surface and scrim. */
  tone?: "studio";
}

const overlayStyle: React.CSSProperties = {
  margin: "auto",
  padding: 0,
  border: "none",
  background: "transparent",
  maxWidth: "100vw",
  maxHeight: "100vh",
  overflow: "visible",
};

const contentStyle: React.CSSProperties = {
  background: "var(--matrix-card)",
  color: "var(--matrix-card-fg)",
  borderRadius: "var(--matrix-radius-xl, 16px)",
  padding: "24px",
  maxWidth: "480px",
  width: "90vw",
  maxHeight: "85vh",
  overflowY: "auto",
  boxShadow: "0 20px 60px rgba(0, 0, 0, 0.15)",
};

export function Dialog({ open, onClose, className, style, overlayStyle: positionedOverlay, boundary, tone, children, "aria-label": ariaLabel, ...rest }: DialogProps) {
  useGettingStartedBlocker(open);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [bounds, setBounds] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open || !boundary) { setBounds(null); return; }
    const measure = () => {
      const rect = boundary.getBoundingClientRect();
      setBounds({ left: rect.left, top: rect.top, width: rect.width, height: rect.height,
        borderRadius: getComputedStyle(boundary).borderRadius });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(boundary);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, boundary]);

  // Read the latest onClose from the listeners without re-subscribing them.
  const onDismiss = useEffectEvent(() => {
    onClose();
  });

  // Drive the native <dialog> from the controlled `open` prop. showModal()
  // gives us focus trapping, an inert background, and Escape handling for free.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Map native dismissal to onClose using DOM listeners (rather than JSX
  // handlers) so the non-interactive <dialog> element carries no a11y-flagged
  // interaction props.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      // Keep visibility controlled by the `open` prop instead of the native
      // Escape-driven close.
      event.preventDefault();
      onDismiss();
    };
    const handleClick = (event: MouseEvent) => {
      // A click whose target is the <dialog> itself originates from the backdrop.
      if (event.target === dialog) onDismiss();
    };
    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("click", handleClick);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("click", handleClick);
    };
  }, []);

  return (
    <dialog ref={dialogRef} className={cn("matrix-dialog-overlay", boundary && "matrix-dialog-overlay--bounded", tone === "studio" && "st-dialog-host")} style={{ ...overlayStyle, ...positionedOverlay,
      ...(boundary ? { position: "fixed", margin: 0, maxWidth: "none", maxHeight: "none", overflow: "hidden",
        display: open ? "flex" : undefined, alignItems: "center", justifyContent: "center",
        background: "rgba(0, 0, 0, 0.4)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)",
        visibility: bounds ? "visible" : "hidden", ...bounds } : {}),
    }} aria-label={ariaLabel}>
      <div className={cn("matrix-dialog", tone === "studio" && "st-dialog", className)} style={{ ...(tone === "studio" ? {} : contentStyle),
        ...(boundary ? { width: "calc(100% - 32px)", maxHeight: "calc(100% - 32px)" } : {}), ...style }} {...rest}>
        {children}
      </div>
    </dialog>
  );
}
