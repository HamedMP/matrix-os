import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "./cn.js";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children?: ReactNode;
}

const baseStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "8px",
  fontWeight: 500,
  fontFamily: "var(--matrix-font-sans)",
  borderRadius: "var(--matrix-radius-md)",
  cursor: "pointer",
  transition: "opacity 0.1s ease-out, background-color 0.1s ease-out",
  border: "none",
  outline: "none",
  textDecoration: "none",
  lineHeight: 1,
};

// Colors per variant and state live in styles.css as --matrix-btn-bg / --matrix-btn-fg.
const variantStyle: React.CSSProperties = {
  background: "var(--matrix-btn-bg)",
  color: "var(--matrix-btn-fg)",
};

const sizeStyles: Record<ButtonSize, React.CSSProperties> = {
  sm: { padding: "6px 12px", fontSize: "0.8125rem" },
  md: { padding: "8px 20px", fontSize: "0.875rem" },
  lg: { padding: "12px 28px", fontSize: "1rem" },
  icon: { padding: "8px", width: "36px", height: "36px" },
};

export function Button({
  variant = "primary",
  size = "md",
  type = "button",
  className,
  style,
  disabled,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn("matrix-btn", `matrix-btn-${variant}`, className)}
      style={{
        ...baseStyle,
        ...variantStyle,
        ...(variant === "secondary" ? { border: "1px solid var(--matrix-border)" } : {}),
        ...sizeStyles[size],
        ...(disabled ? { background: "var(--muted, var(--bg-disabled))", color: "var(--muted-foreground, var(--text-disabled))", cursor: "not-allowed" } : {}),
        ...style,
      }}
      disabled={disabled}
      {...rest}
    >
      {children}
    </button>
  );
}
