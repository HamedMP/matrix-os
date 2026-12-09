import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * An anchored overlay: light dismiss (outside click, Esc), returns focus to the
 * anchor, never pushes layout. Raised surface with the Figma popover shadow.
 */
export function Popover({ anchor, open, onClose, children, align = "start", side = "bottom", width, label }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  children: ReactNode;
  align?: "start" | "end";
  side?: "bottom" | "top" | "right";
  width?: number;
  label: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const rect = anchor.current.getBoundingClientRect();
    const w = width ?? 240;
    let left = side === "right" ? rect.right + 6 : align === "start" ? rect.left : rect.right - w;
    left = Math.max(6, Math.min(left, window.innerWidth - w - 6));
    const top = side === "bottom" ? rect.bottom + 4 : side === "right" ? rect.top : rect.top - 4;
    setPosition({ left, top });
  }, [open, anchor, align, side, width]);

  // Callers pass inline closures; keep the latest without re-running the open effect.
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; });

  useEffect(() => {
    if (!open) return;
    const anchorEl = anchor.current;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchorEl?.contains(target)) return;
      closeRef.current();
    };
    // Esc closes even before focus has moved into the panel.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeRef.current();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    const focusFirst = requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLElement>("[role=menuitem],button,input,[tabindex='0']")?.focus();
    });
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(focusFirst);
      anchorEl?.focus({ preventScroll: true });
    };
  }, [open, anchor]);

  if (!open || !position) return null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])") ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };
  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="fixed z-[60] rounded-lg border border-border-default bg-surface-raised p-1 shadow-[0_1px_1.5px_rgba(0,0,0,0.06),0_8px_12px_rgba(0,0,0,0.12)]"
      style={{ left: position.left, top: position.top, width: width ?? 240, ...(side === "top" ? { transform: "translateY(-100%)" } : {}) }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function MenuLabel({ children }: { children: string }) {
  return <div className="type-caption-medium px-2 pt-1.5 pb-1 uppercase text-text-faint">{children}</div>;
}

export function MenuItem({ children, onSelect, selected = false, disabled = false, lead, trail }: {
  children: ReactNode;
  onSelect(): void;
  selected?: boolean;
  disabled?: boolean;
  lead?: ReactNode;
  trail?: ReactNode;
}) {
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      aria-current={selected || undefined}
      onClick={() => { if (!disabled) onSelect(); }}
      onKeyDown={(event) => { if (!disabled && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onSelect(); } }}
      className={`type-body flex h-8 items-center gap-2 rounded-md px-2 text-text-primary outline-none hover:bg-surface-hover focus-visible:bg-surface-hover focus:bg-surface-hover aria-disabled:opacity-40 ${selected ? "bg-sidebar-hover" : ""}`}
    >
      {lead}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trail}
    </div>
  );
}

export function MenuDivider() {
  return <div className="mx-1 my-1 h-px bg-border-default" />;
}
