import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "./cn.js";

export type BadgeVariant = "default" | "success" | "warning" | "error";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  children?: ReactNode;
}

const baseStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
  padding: "2px 10px",
  fontSize: "0.75rem",
  fontWeight: 500,
  borderRadius: "9999px",
  lineHeight: 1.5,
  whiteSpace: "nowrap",
};

const variantStyles: Record<BadgeVariant, React.CSSProperties> = {
  default: {
    background: "color-mix(in srgb, var(--matrix-fg) 10%, var(--matrix-bg))",
    color: "var(--matrix-fg)",
    border: "1px solid color-mix(in srgb, var(--matrix-fg) 30%, var(--matrix-bg))",
  },
  success: {
    background: "color-mix(in srgb, var(--matrix-success) 10%, var(--matrix-bg))",
    color: "var(--matrix-success-text)",
    border: "1px solid color-mix(in srgb, var(--matrix-success) 30%, var(--matrix-bg))",
  },
  warning: {
    background: "color-mix(in srgb, var(--matrix-warning) 10%, var(--matrix-bg))",
    color: "var(--matrix-warning-text)",
    border: "1px solid color-mix(in srgb, var(--matrix-warning) 30%, var(--matrix-bg))",
  },
  error: {
    background: "color-mix(in srgb, var(--matrix-destructive) 10%, var(--matrix-bg))",
    color: "var(--matrix-destructive-text)",
    border: "1px solid color-mix(in srgb, var(--matrix-destructive) 30%, var(--matrix-bg))",
  },
};

export function Badge({ variant = "default", className, style, children, ...rest }: BadgeProps) {
  return (
    <span
      className={cn("matrix-badge", `matrix-badge-${variant}`, className)}
      style={{ ...baseStyle, ...variantStyles[variant], ...style }}
      {...rest}
    >
      {children}
    </span>
  );
}
