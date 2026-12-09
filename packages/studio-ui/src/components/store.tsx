import { Check, CircleAlert, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";

export type IntegrationState = "connected" | "needs-connecting" | "optional" | "failed";

/** Store/Integration chip (3203:6884): service mark + name + state. Failed outlines the chip in red. */
export function IntegrationChip({ name, mark, state, onClick }: { name: string; mark: ReactNode; state: IntegrationState; onClick?(): void }) {
  const status =
    state === "connected" ? (
      <span className="flex items-center gap-0.5 text-tint-text-done"><Icon icon={Check} size={12} />Connected</span>
    ) : state === "needs-connecting" ? (
      <span className="flex items-center gap-1 text-tint-text-needs-you"><span aria-hidden className="size-1.5 rounded-full bg-status-needs-you" />Needs connecting</span>
    ) : state === "failed" ? (
      <span className="flex items-center gap-1 text-tint-text-failed"><Icon icon={CircleAlert} size={12} />Couldn&apos;t connect</span>
    ) : (
      <span className="text-text-faint">Optional</span>
    );
  const body = (
    <>
      {mark}
      <span className="type-small-medium text-text-primary">{name}</span>
      <span className="type-small">{status}</span>
    </>
  );
  const box = cx("inline-flex h-[26px] items-center gap-1.5 rounded-md border bg-surface-base px-2", state === "failed" ? "border-status-failed" : "border-border-default");
  return onClick ? (
    <button type="button" onClick={onClick} className={cx(box, "hover:bg-surface-hover")}>{body}</button>
  ) : (
    <span className={box}>{body}</span>
  );
}

export type StepState = "done" | "current" | "upcoming";

/** Store/Step (3203:6884): numbered step marker with a label. Done = filled check, current = ring, upcoming = faint ring. */
export function Step({ index, label, state, variant = "store" }: { index: number; label: string; state: StepState; variant?: "store" | "flow" }) {
  // "flow" = the first-run stepper (3a.2 `3040:6070`): done is a green check, current a filled number, upcoming a faint number.
  const marker = variant === "flow"
    ? state === "done" ? "bg-status-done text-brand-on-accent" : state === "current" ? "bg-action-primary text-action-primary-fg" : "bg-action-secondary text-text-muted"
    : state === "done" ? "bg-action-primary text-action-primary-fg" : state === "current" ? "border-[1.5px] border-text-primary text-text-primary" : "border border-border-strong text-text-faint";
  return (
    <span className="inline-flex items-center gap-2" aria-current={state === "current" ? "step" : undefined}>
      <span className={cx("type-caption-medium inline-flex size-[18px] items-center justify-center rounded-full", marker)}>
        {state === "done" ? <Icon icon={Check} size={11} /> : index}
      </span>
      <span className={cx("type-small-medium", state === "upcoming" ? "text-text-faint" : "text-text-primary")}>{label}</span>
    </span>
  );
}

/** Discover/Evidence chip (3203:6667): a small sunken chip that links to its source (interview, file, run). */
export function EvidenceChip({ icon, label, onClick }: { icon: Glyph; label: string; onClick?(): void }) {
  const body = (
    <>
      <GlyphIcon glyph={icon} size={14} />
      <span className="type-small">{label}</span>
    </>
  );
  const box = "inline-flex h-6 items-center gap-1.5 rounded-md bg-surface-hover px-2 text-text-muted";
  return onClick ? (
    <button type="button" onClick={onClick} className={cx(box, "hover:text-text-primary")}>{body}</button>
  ) : (
    <span className={box}>{body}</span>
  );
}

/** Store/Permission row (3203:6884): shield glyph tile, what the app can do, and the limit in one line. */
export function PermissionRow({ title, detail, icon = ShieldCheck }: { title: string; detail: string; icon?: Glyph }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-hover text-text-muted">
        <GlyphIcon glyph={icon} size={14} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="type-body-medium text-text-primary">{title}</span>
        <span className="type-small text-text-muted">{detail}</span>
      </span>
    </div>
  );
}

/** Store/App row (3203:6884): app icon, name, one-line pitch, category · rating, and one action. */
export function AppRow({ icon, name, pitch, meta, action, className }: { icon: ReactNode; name: string; pitch: string; meta?: string; action?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex items-start gap-3", className)}>
      <span className="flex size-10 shrink-0 items-center justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{name}</span>
        <span className="type-small truncate text-text-muted">{pitch}</span>
        {meta ? <span className="type-caption text-text-faint">{meta}</span> : null}
      </span>
      {action}
    </div>
  );
}
