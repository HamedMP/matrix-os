import type { ReactNode } from "react";
import { cx } from "../lib/cx";

/** Studio/Kbd (3030:62): shortcut hint. 18px, hairline, muted. */
export function Kbd({ children, className }: { children: string; className?: string }) {
  return (
    <kbd className={cx("type-caption inline-flex h-[18px] shrink-0 items-center rounded-[4px] border border-border-default bg-surface-sunken px-[5px] font-sans text-text-muted", className)}>
      {children}
    </kbd>
  );
}

export type PillTone = "neutral" | "working" | "needs-you" | "done" | "failed" | "info" | "brand";

const PILL: Record<PillTone, string> = {
  neutral: "bg-action-secondary text-text-muted",
  working: "bg-tint-working text-tint-text-working",
  "needs-you": "bg-tint-needs-you text-tint-text-needs-you",
  done: "bg-tint-done text-tint-text-done",
  failed: "bg-tint-failed text-tint-text-failed",
  info: "bg-tint-info text-tint-text-info",
  brand: "bg-brand-accent text-brand-on-accent",
};

/** Studio/Pill (3030:56): compact state label (11/14 medium). Needs you, Failed, Beta, plan names. */
export function Pill({ tone = "neutral", children, className }: { tone?: PillTone; children: ReactNode; className?: string }) {
  return (
    <span className={cx("type-caption-medium inline-flex shrink-0 items-center whitespace-nowrap rounded-[4px] px-1.5 py-0.5", PILL[tone], className)}>
      {children}
    </span>
  );
}
