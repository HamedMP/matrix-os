import type { LucideIcon } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Icon } from "../foundations/icons";
import { cx } from "../lib/cx";
import { Spinner } from "./status";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "destructive" | "accent";
export type ButtonSize = "sm" | "md";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-action-primary text-action-primary-fg hover:opacity-90",
  secondary: "bg-action-secondary text-text-primary hover:bg-sidebar-hover",
  outline: "border border-border-strong bg-surface-base text-text-primary hover:bg-surface-hover",
  ghost: "text-text-primary hover:bg-surface-hover",
  destructive: "bg-status-failed text-brand-on-accent hover:opacity-90",
  /** Brand accent (Office homes 3166:134394: New document, Draft it, Resume). */
  accent: "bg-brand-accent text-brand-on-accent hover:opacity-90",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "h-6 gap-1.5 px-2 type-small-medium",
  md: "h-7 gap-1.5 px-2.5 type-body-medium",
};

/**
 * Studio/Button (3030:126). Studio density: sm 24px / md 28px, radius 8, 12-13px medium.
 * One primary per view. `loading` keeps the width and shows the working arc.
 */
export const Button = forwardRef<HTMLButtonElement, {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  /** Trailing content such as a Kbd hint. */
  trail?: ReactNode;
  loading?: boolean;
  children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>>(function Button(
  { variant = "secondary", size = "md", icon, trail, loading = false, children, className, disabled, type = "button", ...rest },
  ref,
) {
  const glyph = size === "md" ? 14 : 12;
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-md transition-[background-color,opacity] duration-100 disabled:pointer-events-none disabled:opacity-50",
        SIZE[size],
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner size={glyph} color="currentColor" /> : icon ? <Icon icon={icon} size={glyph} /> : null}
      {children}
      {trail}
    </button>
  );
});

/**
 * Studio/Icon button (3030:160). Toolbar and rail actions: sm 24px (14px glyph), md 28px (16px glyph).
 * Hover = sidebar/hover, active/pressed = sidebar/selected with a primary glyph.
 */
export const IconButton = forwardRef<HTMLButtonElement, {
  icon?: LucideIcon;
  /** A custom glyph instead of `icon`. */
  children?: ReactNode;
  label: string;
  size?: "sm" | "md";
  active?: boolean;
  /** Show the label as a native tooltip (default true). */
  tooltip?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">>(function IconButton(
  { icon, children, label, size = "sm", active = false, tooltip = true, className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={tooltip ? label : undefined}
      aria-pressed={active || undefined}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-md transition-colors duration-100 disabled:pointer-events-none disabled:opacity-40",
        size === "sm" ? "size-6" : "size-7",
        active ? "bg-sidebar-selected text-text-primary" : "text-text-muted hover:bg-sidebar-hover",
        className,
      )}
      {...rest}
    >
      {icon ? <Icon icon={icon} size={size === "sm" ? 14 : 16} /> : children}
    </button>
  );
});
