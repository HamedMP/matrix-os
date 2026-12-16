"use client";

/** Quiet suggestions under the composer (design: Main). Each is a 44 px tap target. */
export interface Suggestion {
  label: string;
  onSelect(): void;
  expanded?: boolean;
}

export function Suggestions({ label, items, disabled = false }: { label: string; items: readonly Suggestion[]; disabled?: boolean }) {
  return (
    <ul aria-label={label} className="bb-suggestions">
      {items.map((item) => (
        <li key={item.label}>
          <button
            type="button"
            className="bb-suggestion"
            disabled={disabled}
            aria-expanded={item.expanded}
            onClick={item.onSelect}
          >
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
