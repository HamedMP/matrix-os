import { Check, ChevronDown, Search } from "lucide-react";
import { forwardRef, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from "react";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";
import { Kbd } from "./badges";
import { MenuItem, Popover } from "./popover";

/**
 * Studio/Input (3030:176): 28px field, radius 8, hairline. Focus swaps the border to ring;
 * no inner glow. `invalid` uses the failed border; disabled is 50%.
 */
export const Input = forwardRef<HTMLInputElement, { invalid?: boolean; lead?: ReactNode; trail?: ReactNode; inputClassName?: string } & InputHTMLAttributes<HTMLInputElement>>(
  function Input({ invalid = false, lead, trail, className, inputClassName, disabled, ...rest }, ref) {
    return (
      <span
        className={cx(
          "inline-flex h-7 items-center gap-1.5 rounded-md border bg-surface-base px-2 transition-colors duration-100 focus-within:border-ring",
          invalid ? "border-status-failed focus-within:border-status-failed" : "border-border-default",
          disabled && "opacity-50",
          className,
        )}
      >
        {lead}
        <input
          ref={ref}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          className={cx("type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint focus-visible:outline-none", inputClassName)}
          {...rest}
        />
        {trail}
      </span>
    );
  },
);

/** Multi-line field with the Input treatment (radius 8, hairline, ring on focus). */
export const Textarea = forwardRef<HTMLTextAreaElement, { invalid?: boolean } & TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
  { invalid = false, className, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cx(
        "type-body min-h-16 resize-y rounded-md border bg-surface-base px-2 py-1.5 text-text-primary outline-none placeholder:text-text-faint focus:border-ring focus-visible:outline-none disabled:opacity-50",
        invalid ? "border-status-failed" : "border-border-default",
        className,
      )}
      {...rest}
    />
  );
});

/** The default hint: Figma's "⌘K" on macOS, the platform's own "Ctrl+K" elsewhere. */
const DEFAULT_SEARCH_SHORTCUT = typeof navigator !== "undefined" && !/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "Ctrl+K" : "⌘K";

/** Studio/Search (3030:196): filled field on chrome with a ⌘K hint. Focus lifts it to the base surface. */
export const SearchField = forwardRef<HTMLInputElement, { shortcut?: string } & InputHTMLAttributes<HTMLInputElement>>(function SearchField(
  { shortcut = DEFAULT_SEARCH_SHORTCUT, className, placeholder = "Search", ...rest },
  ref,
) {
  return (
    <span
      className={cx(
        "flex h-7 items-center gap-1.5 rounded-md border border-transparent bg-sidebar-hover pr-1.5 pl-2 text-text-muted focus-within:border-ring focus-within:bg-surface-base",
        className,
      )}
    >
      <Icon icon={Search} size={14} />
      <input
        ref={ref}
        type="search"
        placeholder={placeholder}
        className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-muted focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
        {...rest}
      />
      {shortcut ? <Kbd>{shortcut}</Kbd> : null}
    </span>
  );
});

/** Studio/Switch (3030:206): 28x16 track. On = primary. */
export function Switch({ checked, onChange, label, disabled = false, className }: {
  checked: boolean;
  onChange(next: boolean): void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-100 disabled:opacity-50",
        checked ? "bg-action-primary" : "bg-border-strong",
        className,
      )}
    >
      <span
        aria-hidden
        className={cx("absolute top-0.5 size-3 rounded-full bg-surface-base shadow-[var(--shadow-card)] transition-transform duration-100", checked ? "translate-x-[14px]" : "translate-x-0.5")}
        style={checked ? { background: "var(--action-primary-fg)" } : undefined}
      />
    </button>
  );
}

/** A 14px check box with the switch's on colour. */
export function Checkbox({ checked, onChange, label, disabled = false, children }: {
  checked: boolean;
  onChange(next: boolean): void;
  label?: string;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <label className={cx("type-small inline-flex items-center gap-2 text-text-primary", disabled && "opacity-50")}>
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={children ? undefined : label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-100",
          checked ? "border-action-primary bg-action-primary text-action-primary-fg" : "border-border-strong bg-surface-base",
        )}
      >
        {checked ? <Icon icon={Check} size={10} /> : null}
      </button>
      {children}
    </label>
  );
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  disabled?: boolean;
}

/** Studio/Select (3030:214): value + chevron, 28px. Opens a listbox menu; arrow keys, Enter, Esc. */
export function Select<T extends string>({ value, options, onChange, label, width, className, disabled = false }: {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange(next: T): void;
  label: string;
  width?: number;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // The list is at least as wide as the trigger; measured when it opens, never during render.
  const [menuWidth, setMenuWidth] = useState(180);
  const anchor = useRef<HTMLButtonElement>(null);
  const current = options.find((option) => option.value === value);
  const show = () => {
    setMenuWidth(Math.max(anchor.current?.offsetWidth ?? 0, 180));
    setOpen(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      show();
    }
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current?.label ?? value}`}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        className={cx(
          "type-body inline-flex h-7 shrink-0 items-center gap-2 rounded-md border border-border-default bg-surface-base pr-2 pl-2.5 text-text-primary hover:bg-surface-hover disabled:opacity-50",
          open && "border-ring",
          className,
        )}
      >
        <span className="truncate">{current?.label ?? value}</span>
        <Icon icon={ChevronDown} size={14} className="text-text-muted" />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label={label} role="listbox" width={width ?? menuWidth}>
        {options.map((option) => (
          <MenuItem
            key={option.value}
            role="option"
            checked={option.value === value}
            disabled={option.disabled}
            trail={option.hint ? <span className="type-caption shrink-0 text-text-faint">{option.hint}</span> : undefined}
            onSelect={() => {
              onChange(option.value);
              setOpen(false);
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Popover>
    </>
  );
}

/**
 * Segmented control (Model menu effort): secondary track, selected segment raised with the card shadow.
 * `lg` is the launch picker's kind switch (3b.16 `3090:46104`): 28px segments with a 14px icon, full width.
 */
export function SegmentedControl<T extends string>({ value, options, onChange, label, size = "sm", fill = false, variant = "track", className }: {
  value: T;
  /** Segments share the full width equally (3a.2 SSH "Sign in with" `3040:6070`). */
  fill?: boolean;
  /** A faint count after the label ("Needs you 3", 5.2 Swarm filters `3061:16660`). */
  options: ReadonlyArray<{ value: T; label: string; icon?: Glyph; count?: number }>;
  onChange(next: T): void;
  label: string;
  size?: "sm" | "md" | "lg";
  /** `plain`: no track; the selected segment is a bordered box (5.2 Swarm filters `3061:16660`). */
  variant?: "track" | "plain";
  className?: string;
}) {
  const plain = variant === "plain";
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const at = options.findIndex((option) => option.value === value);
    const next = options[(at + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length];
    if (next) onChange(next.value);
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={cx(fill ? "flex w-full" : "inline-flex shrink-0", plain ? "items-center gap-1" : "gap-0.5 rounded-md bg-action-secondary p-0.5", className)}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cx(
              // Labels never wrap: in a narrow window the text beside the control truncates instead.
              "type-small-medium flex items-center gap-1.5 whitespace-nowrap",
              plain ? "px-2" : "px-2.5",
              fill ? "min-w-0 flex-1 justify-center" : "shrink-0",
              plain ? (selected ? "h-6 rounded-md" : "h-[22px] rounded-sm") : size === "sm" ? "h-[22px] rounded-sm" : size === "md" ? "h-6 rounded-sm" : "h-7 rounded-md",
              plain
                ? selected ? "border border-border-default bg-surface-raised text-text-primary" : "text-text-muted hover:bg-sidebar-hover hover:text-text-primary"
                : selected ? "bg-surface-raised text-text-primary shadow-[var(--shadow-card)]" : "text-text-muted hover:text-text-primary",
            )}
          >
            {option.icon ? <GlyphIcon glyph={option.icon} size={14} /> : null}
            {option.label}
            {option.count !== undefined ? <span className="type-caption text-text-faint">{option.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Studio/Page tab (3030:224): underlined page tabs (Schedules / Runs). 2px primary underline when active. */
export function PageTabs<T extends string>({ value, tabs, onChange, label, className }: {
  value: T;
  /** `attention`: a count waiting on the person draws in needs-you orange (3c.1 "Activity 2"). */
  tabs: ReadonlyArray<{ value: T; label: string; count?: number; attention?: boolean }>;
  onChange(next: T): void;
  label: string;
  className?: string;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const at = tabs.findIndex((tab) => tab.value === value);
    const next = tabs[(at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    if (next) onChange(next.value);
  };
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className={cx("flex items-end gap-5", className)}>
      {tabs.map((tab) => {
        const selected = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.value)}
            className={cx(
              "type-body-medium flex h-8 items-center gap-1.5 border-b-2 px-0.5",
              selected ? "border-action-primary text-text-primary" : "border-transparent text-text-muted hover:text-text-primary",
            )}
          >
            {tab.label}
            {tab.count !== undefined ? <span className={cx("type-caption", tab.attention && tab.count > 0 ? "text-status-needs-you" : "text-text-faint")}>{tab.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** A labelled field: label (12 medium), control, then a muted hint or a failed error line. */
export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="type-small-medium text-text-primary">
        {label}
      </label>
      {children(id)}
      {error ? <span className="type-small text-tint-text-failed">{error}</span> : hint ? <span className="type-small text-text-muted">{hint}</span> : null}
    </div>
  );
}
