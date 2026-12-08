/** 3034:346 effort segmented control (Low · Medium · High) at the bottom of the model menu. */
export function ChatEffortControl({ label = "Effort", value, options, onChange }: {
  label?: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange(value: string): void;
}) {
  return (
    <div className="flex items-center gap-3 text-xs">
      <span style={{ color: "var(--text-secondary)" }}>{label}</span>
      <div role="radiogroup" aria-label={label} className="ml-auto inline-flex rounded-lg border p-0.5" style={{ borderColor: "var(--border-default)" }}>
        {options.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={option.value === value} onClick={() => onChange(option.value)}
            className="rounded-md px-2.5 py-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={option.value === value ? { background: "var(--bg-hover, var(--surface-hover))", color: "var(--text-primary)" } : { color: "var(--text-secondary)" }}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
