import type { ComponentPropsWithRef } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "../../cn.js";

export interface IconButtonProps extends Omit<ComponentPropsWithRef<"button">, "children"> {
  icon: LucideIcon;
  /** Required accessible name; also the tooltip text. */
  label: string;
  size?: "sm" | "md";
  active?: boolean;
}

/** Figma Icon button `3030:129` (sm 24, md 28; default, hover, active). */
export function IconButton({ icon: Icon, label, size = "sm", active, className, type = "button", ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      className={cn("st-icon-btn", className)}
      data-size={size}
      data-state={active ? "active" : undefined}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon aria-hidden strokeWidth={1.75} />
    </button>
  );
}
