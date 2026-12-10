import type { ComponentPropsWithRef, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export type StatusItemTone = "default" | "ok" | "warn" | "error" | "accent";

export interface StatusItemProps extends Omit<ComponentPropsWithRef<"button">, "children" | "onClick"> {
  icon?: LucideIcon;
  tone?: StatusItemTone;
  children: ReactNode;
  /** When set, the item is a button (e.g. the fleet health segment opens the Computers popover). */
  onClick?: () => void;
  label?: string;
  "aria-expanded"?: boolean;
}

/** Figma Status bar item `3031:635` (default, ok, warn, error, accent). */
export function StatusItem({ icon: Icon, tone = "default", children, onClick, label, ...rest }: StatusItemProps) {
  const { "aria-expanded": expanded, ...buttonProps } = rest;
  const content = (
    <>
      {Icon ? <Icon aria-hidden strokeWidth={1.75} /> : null}
      <span>{children}</span>
    </>
  );
  if (onClick) {
    return (
      <button type="button" {...buttonProps} className="st-status-item" data-tone={tone} onClick={onClick} aria-label={label} aria-expanded={expanded}>
        {content}
      </button>
    );
  }
  return <span className="st-status-item" data-tone={tone} aria-label={label}>{content}</span>;
}
