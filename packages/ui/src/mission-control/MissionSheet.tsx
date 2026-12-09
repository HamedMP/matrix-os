import { useEffect, useEffectEvent, useRef, type KeyboardEvent, type ReactNode } from "react";

/** Marks elements that open a sheet themselves (rows, "Open fleet"), so their own click toggles instead of light dismiss. */
export const SHEET_TOGGLE_ATTR = "data-mc-sheet-toggle";
const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Overlay sheet for the goal and Fleet drawers (Figma 85.2, 85.5; UX rules 2 and 3): it covers the board without
 * reflowing it, takes focus on open, keeps Tab inside, closes on Escape or an outside press, and gives focus back.
 */
export function MissionSheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // The sheet itself takes focus: its first control can be an info button whose tooltip would then open by itself.
    ref.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target || ref.current?.contains(target)) return;
      // Menus, selects and dialogs portal outside the sheet; a toggle row handles its own click.
      if (target.closest(`[${SHEET_TOGGLE_ATTR}], [role="menu"], [role="listbox"], dialog`)) return;
      close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
      event.preventDefault();
      last.focus();
    }
  };

  return (
    <div ref={ref} className="mc-sheet st-root" role="dialog" aria-modal="false" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
