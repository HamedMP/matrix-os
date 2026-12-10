import type { KeyboardEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** `badge` renders after the label (a count); it is not part of the tab's accessible name. */
export interface PageTabItem { id: string; label: string; badge?: ReactNode; icon?: LucideIcon }

export interface PageTabsProps {
  items: readonly PageTabItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  /** `icon`: each tab shows only its icon (and badge); the label is its tooltip and accessible name (3b.14 strip). */
  variant?: "text" | "icon";
}

/** Figma Page tab `3030:217`: a tablist with arrow-key navigation; the icon variant is 3b.14's right-panel strip. */
export function PageTabs({ items, value, onChange, label, variant = "text" }: PageTabsProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const index = items.findIndex((item) => item.id === value);
    if (index < 0 || items.length === 0) return;
    const next = items[(index + (event.key === "ArrowRight" ? 1 : items.length - 1)) % items.length];
    if (next) {
      event.preventDefault();
      onChange(next.id);
      const list = event.currentTarget;
      requestAnimationFrame(() => list.querySelector<HTMLButtonElement>(`[data-tab-id="${CSS.escape(next.id)}"]`)?.focus());
    }
  };
  return (
    <div className="st-page-tabs" data-variant={variant} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item) => {
        const Icon = variant === "icon" ? item.icon : undefined;
        const badge = typeof item.badge === "number" ? ` ${item.badge}` : item.badge;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-tab-id={item.id}
            className={Icon ? "st-page-tab st-icon-btn" : "st-page-tab"}
            data-size={Icon ? "md" : undefined}
            data-state={Icon && item.id === value ? "active" : undefined}
            aria-selected={item.id === value}
            tabIndex={item.id === value ? 0 : -1}
            onClick={() => onChange(item.id)}
            aria-label={Icon || badge ? item.label : undefined}
            title={Icon ? item.label : undefined}
          >
            {Icon ? <Icon aria-hidden strokeWidth={1.75} /> : item.label}
            {badge}
          </button>
        );
      })}
    </div>
  );
}
