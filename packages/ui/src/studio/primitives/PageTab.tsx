import type { KeyboardEvent, ReactNode } from "react";

/** `badge` renders after the label (a count); it is not part of the tab's accessible name. */
export interface PageTabItem { id: string; label: string; badge?: ReactNode }

export interface PageTabsProps {
  items: readonly PageTabItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
}

/** Figma Page tab `3030:217`: a tablist with arrow-key navigation. */
export function PageTabs({ items, value, onChange, label }: PageTabsProps) {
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
    <div className="st-page-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          data-tab-id={item.id}
          className="st-page-tab"
          aria-selected={item.id === value}
          tabIndex={item.id === value ? 0 : -1}
          onClick={() => onChange(item.id)}
          aria-label={item.badge ? item.label : undefined}
        >
          {item.label}
          {item.badge}
        </button>
      ))}
    </div>
  );
}
