import { useEffect, useEffectEvent } from "react";
import { X } from "lucide-react";
import { Button } from "../../Button.js";

export type ToastKind = "needs-you" | "done" | "failed" | "update" | "info";

export interface ToastAction { label: string; onClick: () => void; primary?: boolean }

export interface ToastCardProps {
  kind: ToastKind;
  title: string;
  body?: string;
  actions?: readonly ToastAction[];
  /** Undo within the coyote window (5 s); the toast closes itself when the window ends. */
  undo?: { onUndo: () => void; ms?: number };
  /** Done toasts auto-dismiss after 6 s (Figma motion board). */
  autoDismissMs?: number;
  onDismiss: () => void;
}

/** Figma Toast `3032:319` with an optional Undo action. */
export function ToastCard({ kind, title, body, actions = [], undo, autoDismissMs, onDismiss }: ToastCardProps) {
  const dismiss = useEffectEvent(() => onDismiss());
  const ms = undo ? (undo.ms ?? 5_000) : autoDismissMs ?? (kind === "done" ? 6_000 : undefined);
  useEffect(() => {
    if (!ms) return;
    const timer = setTimeout(dismiss, ms);
    return () => clearTimeout(timer);
  }, [ms]);
  const all: ToastAction[] = undo ? [{ label: "Undo", primary: true, onClick: () => { undo.onUndo(); onDismiss(); } }, ...actions] : [...actions];
  return (
    <div className="st-toast" data-kind={kind} role={kind === "failed" || kind === "needs-you" ? "alert" : "status"}>
      <div className="st-toast-head">
        <span className="st-toast-lead" aria-hidden><span className="st-toast-dot" /></span>
        <div className="st-toast-text">
          <span className="st-toast-title">{title}</span>
          {body ? <span className="st-toast-body">{body}</span> : null}
        </div>
        <button type="button" className="st-tab-close" aria-label="Dismiss" onClick={onDismiss}><X aria-hidden strokeWidth={1.75} /></button>
      </div>
      {all.length > 0 ? (
        <div className="st-toast-actions">
          {all.map((action) => (
            <Button key={action.label} tone="studio" size="sm" variant={action.primary ? "secondary" : "ghost"} onClick={action.onClick}>{action.label}</Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
