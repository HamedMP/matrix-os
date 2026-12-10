import type { LucideIcon } from "lucide-react";
import { CircleX, Info, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";
import { Button } from "./button";
import { Switch } from "./form";

/**
 * Studio/Dialog (3032:440): 480px, radius 14, dialog shadow over the scrim, fades in 150ms.
 * Footer right-aligned, primary last. Esc and the scrim cancel; focus is trapped and restored.
 */
export function Dialog({ open, onClose, title, description, children, footer, width = 480, label, lead, aside, scrim = true, titleSize = "heading" }: {
  open: boolean;
  onClose(): void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  label?: string;
  /** Above the title: a back button and stepper (first run 3a.2 `3040:6070`). */
  lead?: ReactNode;
  /** On the title row, right-aligned: a caption such as "Parent · fix-ci" (80.1 `3190:157616`). */
  aside?: ReactNode;
  /** false: no dimmed backdrop, for pickers that sit over the work (80.1). Outside clicks still close. */
  scrim?: boolean;
  /** `title` = 18px for flow dialogs (3a.2-3a.5); default 15px. */
  titleSize?: "heading" | "title";
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusTimer = requestAnimationFrame(() => {
      // An explicit [data-autofocus] wins over whatever focusable comes first (a back button in `lead`).
      const target = panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current?.querySelector<HTMLElement>("button:not([disabled]),input,textarea,[tabindex='0']");
      target?.focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      const focusable = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled]),input:not([disabled]),textarea,select,[tabindex='0']")];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(focusTimer);
      document.removeEventListener("keydown", onKey, true);
      previous?.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className={cx("fixed inset-0 z-[80] flex items-center justify-center animate-fade-in", scrim && "bg-overlay-scrim")} onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={label ? undefined : titleId}
        aria-label={label}
        className="flex max-h-[calc(100vh-48px)] flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-[var(--shadow-dialog)] animate-rise-in"
        style={{ width }}
      >
        <div className="flex flex-col gap-1.5 px-5 pt-5 pb-2">
          {lead ? <div className="mb-2.5 flex items-center">{lead}</div> : null}
          {aside ? (
            <div className="flex items-baseline gap-3">
              <h2 id={titleId} className={cx(titleSize === "title" ? "type-title" : "type-heading", "m-0 min-w-0 flex-1 text-text-primary")}>{title}</h2>
              <div className="shrink-0">{aside}</div>
            </div>
          ) : (
            <h2 id={titleId} className={cx(titleSize === "title" ? "type-title" : "type-heading", "m-0 text-text-primary")}>{title}</h2>
          )}
          {description ? <div className="type-body text-text-muted">{description}</div> : null}
        </div>
        {children ? <div className="min-h-0 overflow-auto px-5 pt-2 pb-4">{children}</div> : <div className="h-2" />}
        {footer ? <div className="flex justify-end gap-2 border-t border-border-default bg-surface-sunken px-5 py-3">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The in-app confirm (⌘W on a running terminal): Cancel + one destructive or primary action,
 * with an optional "Don't ask again" switch.
 */
export function ConfirmDialog({ open, title, description, confirmLabel, cancelLabel = "Cancel", destructive = true, dontAskLabel, onConfirm, onCancel }: {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  dontAskLabel?: string;
  onConfirm(dontAskAgain: boolean): void;
  onCancel(): void;
}) {
  const [dontAsk, setDontAsk] = useState(false);
  // Each request starts unticked: reset when the dialog answers, not in an effect.
  const cancel = () => {
    setDontAsk(false);
    onCancel();
  };
  const confirm = () => {
    setDontAsk(false);
    onConfirm(dontAsk);
  };
  return (
    <Dialog
      open={open}
      onClose={cancel}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={cancel}>{cancelLabel}</Button>
          <Button variant={destructive ? "destructive" : "primary"} data-autofocus onClick={confirm}>{confirmLabel}</Button>
        </>
      }
    >
      {dontAskLabel ? (
        <label className="type-small flex items-center gap-2 text-text-muted">
          <Switch checked={dontAsk} onChange={setDontAsk} label={dontAskLabel} />
          {dontAskLabel}
        </label>
      ) : null}
    </Dialog>
  );
}

export type ToastKind = "needs-you" | "done" | "failed" | "update" | "info";

const TOAST_DOT: Record<ToastKind, string> = {
  "needs-you": "var(--status-needs-you)",
  done: "var(--status-done)",
  failed: "var(--status-failed)",
  update: "var(--brand-accent)",
  info: "var(--status-info)",
};

/**
 * Studio/Toast (3032:412): top-right, one stack (the shell's notification host). 340px, radius 14,
 * float shadow. Needs you persists until handled; Done auto-dismisses after 6s (the host decides).
 */
export function Toast({ kind, title, body, actions, onDismiss, className }: {
  kind: ToastKind;
  title: string;
  body?: string;
  actions?: ReactNode;
  onDismiss?(): void;
  className?: string;
}) {
  return (
    <div role={kind === "needs-you" || kind === "failed" ? "alert" : "status"} className={cx("flex w-[340px] flex-col gap-2.5 rounded-xl border border-border-default bg-surface-raised p-3 shadow-[var(--shadow-float)] animate-fade-in", className)}>
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="flex h-[18px] w-4 shrink-0 items-center justify-center">
          <span className="size-[7px] rounded-full" style={{ background: TOAST_DOT[kind] }} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="type-body-medium text-text-primary">{title}</span>
          {body ? <span className="type-small text-text-muted">{body}</span> : null}
        </div>
        {onDismiss ? (
          <button type="button" aria-label="Dismiss" onClick={onDismiss} className="-m-0.5 inline-flex size-[18px] shrink-0 items-center justify-center rounded-sm text-text-muted hover:bg-surface-hover hover:text-text-primary">
            <Icon icon={X} size={14} />
          </button>
        ) : null}
      </div>
      {actions ? <div className="flex gap-1.5 pl-[26px]">{actions}</div> : null}
    </div>
  );
}

/**
 * Studio/Empty state (3032:470): one line, two actions. Icon in a 40px soft circle.
 * Never a spinner on the main path.
 */
export function EmptyState({ icon, title, description, actions, className }: {
  icon: Glyph;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("flex w-[420px] max-w-full flex-col items-center gap-3 p-6 text-center", className)}>
      <span className="flex size-10 items-center justify-center rounded-[20px] bg-surface-hover text-text-primary">
        <GlyphIcon glyph={icon} size={18} />
      </span>
      <div className="flex flex-col items-center gap-1">
        <span className="type-body-strong text-text-primary">{title}</span>
        {description ? <span className="type-small max-w-[340px] text-text-muted">{description}</span> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </div>
  );
}

/**
 * Studio/Error banner (3034:800): inline, tinted, one sentence + one action.
 * No provider names or raw errors; pass a short, safe sentence.
 */
export function ErrorBanner({ message, action, icon = CircleX, className }: { message: string; action?: ReactNode; icon?: LucideIcon; className?: string }) {
  return (
    <div role="alert" className={cx("flex items-center gap-2.5 rounded-lg bg-tint-failed py-2 pr-2 pl-3", className)}>
      <Icon icon={icon} size={16} className="text-status-failed" />
      <span className="type-small min-w-0 flex-1 text-tint-text-failed">{message}</span>
      {action}
    </div>
  );
}

/** Short copy up front, details behind an "i" (Figma 88 Studio/Info tip). Hover or focus shows it; Esc hides. */
export function InfoTip({ children, label = "More info", side = "bottom" }: { children: ReactNode; label?: string; side?: "bottom" | "top" }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="relative inline-flex" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
        className="inline-flex size-4 items-center justify-center rounded-full text-text-faint hover:text-text-muted"
      >
        <Icon icon={Info} size={12} />
      </button>
      {open ? (
        <span
          id={id}
          role="tooltip"
          className={cx(
            "type-small absolute left-1/2 z-50 w-56 -translate-x-1/2 rounded-md border border-border-default bg-surface-raised p-2 text-left text-text-muted shadow-[var(--shadow-float)]",
            side === "bottom" ? "top-full mt-1" : "bottom-full mb-1",
          )}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}

/** A one-line hover/focus label for an element (dark chip, 11px). Wrap the trigger. */
export function Tooltip({ label, children, side = "bottom" }: { label: string; children: ReactNode; side?: "bottom" | "top" | "right" }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const place = side === "bottom" ? "top-full left-1/2 mt-1 -translate-x-1/2" : side === "top" ? "bottom-full left-1/2 mb-1 -translate-x-1/2" : "top-1/2 left-full ml-1.5 -translate-y-1/2";
  return (
    <span
      className="relative inline-flex"
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open ? (
        <span id={id} role="tooltip" className={cx("type-caption pointer-events-none absolute z-50 whitespace-nowrap rounded-sm bg-action-primary px-1.5 py-0.5 text-action-primary-fg", place)}>
          {label}
        </span>
      ) : null}
    </span>
  );
}
