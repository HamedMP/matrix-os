import type { LucideIcon } from "lucide-react";
import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../foundations/icons";
import { cx } from "../lib/cx";

/** The floating-layer surface (Studio/float): raised, hairline, float shadow, radius 10, 4px inset. */
export const FLOAT_SURFACE = "rounded-lg border border-border-default bg-surface-raised p-1 shadow-[var(--shadow-float)]";

export type PopoverSide = "bottom" | "top" | "right" | "left";

/**
 * An anchored overlay. Light dismiss (outside pointer, Esc), focus moves into the panel
 * and returns to the anchor, arrow keys walk menu items. Never pushes layout.
 */
export function Popover({ anchor, open, onClose, children, align = "start", side = "bottom", width, label, role = "dialog", className, autoFocus = true }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  children: ReactNode;
  align?: "start" | "end";
  side?: PopoverSide;
  width?: number;
  label: string;
  role?: "dialog" | "menu" | "listbox";
  className?: string;
  autoFocus?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor.current) {
      setPosition(null);
      return;
    }
    const rect = anchor.current.getBoundingClientRect();
    const w = width ?? 240;
    let left = side === "right" ? rect.right + 6 : side === "left" ? rect.left - w - 6 : align === "start" ? rect.left : rect.right - w;
    left = Math.max(6, Math.min(left, window.innerWidth - w - 6));
    const top = side === "bottom" ? rect.bottom + 4 : side === "top" ? rect.top - 4 : rect.top;
    setPosition({ left, top });
  }, [open, anchor, align, side, width]);

  // Callers pass inline closures; keep the latest without re-running the open effect.
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const anchorEl = anchor.current;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchorEl?.contains(target)) return;
      closeRef.current();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeRef.current();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    const focusFirst = autoFocus
      ? requestAnimationFrame(() => {
          const items = panel.current?.querySelectorAll<HTMLElement>("[aria-selected=true],[aria-checked=true],[role=menuitem],[role=option],button,input,[tabindex='0']");
          items?.[0]?.focus();
        })
      : 0;
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(focusFirst);
      anchorEl?.focus({ preventScroll: true });
    };
  }, [open, anchor, autoFocus]);

  if (!open || !position) return null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true]),[role=menuitemradio]:not([aria-disabled=true]),[role=option]:not([aria-disabled=true])") ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };
  const transform = side === "top" ? "translateY(-100%)" : undefined;
  return createPortal(
    <div
      ref={panel}
      role={role}
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cx("fixed z-[60] animate-fade-in", FLOAT_SURFACE, className)}
      style={{ left: position.left, top: position.top, width: width ?? 240, transform }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** Menu section label (11 medium, faint). */
export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="type-caption-medium px-2 pt-1.5 pb-1 text-text-faint">{children}</div>;
}

export function MenuSeparator() {
  return <div role="separator" className="-mx-1 my-0.5 h-px bg-border-default" />;
}

/**
 * Studio/Menu item (3032:266): 28px rows, radius 6, icon + label + shortcut.
 * Highlight = hover fill (also follows keyboard focus); destructive uses failed text.
 */
export function MenuItem({ children, onSelect, icon, lead, shortcut, trail, destructive = false, disabled = false, checked, selected = false, role = "menuitem", className }: {
  children: ReactNode;
  onSelect(): void;
  icon?: LucideIcon;
  /** Custom lead (agent mark, computer mark) instead of `icon`. */
  lead?: ReactNode;
  shortcut?: string;
  trail?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  /** Shows a check in the lead slot when true (radio/check menus). */
  checked?: boolean;
  /** The current choice in a plain menu (soft fill, aria-current) when a check column is not wanted. */
  selected?: boolean;
  role?: "menuitem" | "menuitemradio" | "option";
  className?: string;
}) {
  const select = () => {
    if (!disabled) onSelect();
  };
  return (
    <div
      role={role}
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      aria-checked={role === "menuitemradio" ? Boolean(checked) : undefined}
      aria-selected={role === "option" ? Boolean(checked) : undefined}
      aria-current={selected || undefined}
      onClick={select}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select();
        }
      }}
      className={cx(
        "type-body flex h-7 items-center gap-2 rounded-sm px-2 outline-none hover:bg-surface-hover focus:bg-surface-hover aria-disabled:opacity-45 aria-disabled:hover:bg-transparent",
        destructive ? "text-status-failed" : "text-text-primary",
        selected && "bg-sidebar-hover",
        className,
      )}
    >
      {checked !== undefined ? (
        <span className="inline-flex size-3.5 shrink-0 items-center justify-center">{checked ? <Icon icon={Check} size={14} /> : null}</span>
      ) : null}
      {lead ?? (icon ? <Icon icon={icon} size={14} className={destructive ? undefined : "text-text-primary"} /> : null)}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trail}
      {shortcut ? <span className="type-caption shrink-0 text-text-faint">{shortcut}</span> : null}
    </div>
  );
}

/** Studio/Menu (3032:316): a Popover with role=menu and an optional section label. */
export function Menu({ label, title, children, ...popover }: Omit<Parameters<typeof Popover>[0], "role" | "label"> & { label: string; title?: string }) {
  return (
    <Popover {...popover} label={label} role="menu">
      <div className="flex flex-col gap-0.5">
        {title ? <MenuLabel>{title}</MenuLabel> : null}
        {children}
      </div>
    </Popover>
  );
}
