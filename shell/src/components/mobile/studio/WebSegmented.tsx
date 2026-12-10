"use client";

export interface WebSegmentedOption<T extends string> {
  id: T;
  label: string;
}

/** M/Segmented control `3210:191070` on Web Mobile: one choice of a few, read as radio buttons (as on Native). */
export function WebSegmented<T extends string>({ label, options, selected, onSelect, className = "" }: {
  label: string;
  options: readonly WebSegmentedOption<T>[];
  selected: T;
  onSelect: (id: T) => void;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`flex rounded-[10px] bg-secondary p-0.5 ${className}`}>
      {options.map((option) => {
        const checked = option.id === selected;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => { if (!checked) onSelect(option.id); }}
            className={`min-h-9 flex-1 rounded-[8px] text-sm ${checked ? "bg-background font-medium shadow-sm" : "text-muted-foreground"}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
