import { Info, type LucideIcon } from "lucide-react";
import { forwardRef, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Icon } from "./icons";

/** Studio/Icon button (3030:130): 24px square, 14px glyph, soft hover. */
export const IconButton = forwardRef<HTMLButtonElement, {
  /** A lucide icon, or pass a custom glyph as children. */
  icon?: LucideIcon;
  children?: ReactNode;
  label: string;
  size?: 24 | 28 | 32;
  glyph?: number;
  active?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">>(function IconButton(
  { icon, children, label, size = 24, glyph = 14, active = false, className, ...rest }, ref,
) {
  const content = icon ? <Icon icon={icon} size={glyph} /> : children;
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      className={`inline-flex shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-100 hover:bg-sidebar-hover hover:text-text-primary disabled:opacity-40 ${active ? "bg-sidebar-selected text-text-primary" : ""} ${className ?? ""}`}
      style={{ width: size, height: size }}
      {...rest}
    >
      {content}
    </button>
  );
});

/** Studio/Button (3030:72): primary (filled), secondary (outlined), ghost (text). */
export function Button({ variant = "secondary", size = "md", icon, children, className, ...rest }: {
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md";
  icon?: LucideIcon;
  children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const tone = variant === "primary"
    ? "bg-action-primary text-action-primary-fg hover:opacity-90"
    : variant === "secondary"
      ? "border border-border-strong bg-surface-base text-text-primary hover:bg-surface-hover"
      : "text-text-primary hover:bg-surface-hover";
  const box = size === "md" ? "h-7 gap-1.5 px-2.5 type-body-medium" : "h-6 gap-1.5 px-2 type-small-medium";
  return (
    <button type="button" className={`inline-flex shrink-0 items-center justify-center rounded-md transition-colors duration-100 disabled:opacity-40 ${box} ${tone} ${className ?? ""}`} {...rest}>
      {icon ? <Icon icon={icon} size={size === "md" ? 14 : 12} /> : null}
      {children}
    </button>
  );
}

/** Studio/Kbd (3030:62). */
export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="type-caption inline-flex h-[18px] shrink-0 items-center rounded-[4px] border border-border-default bg-surface-sunken px-[5px] text-text-muted">
      {children}
    </kbd>
  );
}

/** Short copy up front, details behind an "i" tip (Hamed's copy rule). Hover or focus shows it; Esc hides. */
export function InfoTip({ children, label = "More info" }: { children: ReactNode; label?: string }) {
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
        onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}
        className="inline-flex size-4 items-center justify-center rounded-full text-text-faint hover:text-text-muted"
      >
        <Icon icon={Info} size={12} />
      </button>
      {open ? (
        <span id={id} role="tooltip" className="type-small absolute top-full left-1/2 z-50 mt-1 w-56 -translate-x-1/2 rounded-md border border-border-default bg-surface-raised p-2 text-text-muted shadow-[0_1px_1.5px_rgba(0,0,0,0.06),0_8px_12px_rgba(0,0,0,0.12)]">
          {children}
        </span>
      ) : null}
    </span>
  );
}
