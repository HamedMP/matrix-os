/** A single-select Settings filter with one tab stop. */
export function SettingsSegmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange(value: T): void;
}) {
  const tabStop = Math.max(0, options.findIndex((option) => option.id === value));
  return (
    <div role="radiogroup" aria-label={label} className="mx-segmented">
      {options.map((option, index) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={option.id === value}
          tabIndex={index === tabStop ? 0 : -1}
          onClick={() => onChange(option.id)}
          onKeyDown={(event) => {
            const last = options.length - 1;
            let next: number;
            switch (event.key) {
              case "ArrowRight":
              case "ArrowDown":
                next = index === last ? 0 : index + 1;
                break;
              case "ArrowLeft":
              case "ArrowUp":
                next = index === 0 ? last : index - 1;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = last;
                break;
              default:
                return;
            }
            event.preventDefault();
            const radio = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
            radio?.focus();
            radio?.click();
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
