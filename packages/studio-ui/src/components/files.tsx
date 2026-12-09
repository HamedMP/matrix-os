import type { LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes, KeyboardEvent, ReactNode } from "react";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";
import { ROW_STATE } from "./rows";

/**
 * Files, Browser and Office parts (Figma sections 70 Files 3151:102837, 71 Browser 3149:103489,
 * 73 Office homes 3166:134394 / 3166:134864). Tokens only; every part is a real button with a keyboard path.
 */

type RowButton = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { selected?: boolean };

/**
 * Nav row (Files sidebar 3151:102745 `sm`, Office home nav 3166:134394 `md`).
 * sm: 24px, 12px label, 14px icon. md: 30px, 13px label. Unselected labels are muted; the
 * selected row gets the soft fill and a primary label (medium on `md`). `lead` replaces the icon
 * (tag dots), `trail` sits on the right (connection dot, count).
 */
export function NavRow({ label, icon, lead, trail, size = "sm", selected = false, className, ...rest }: RowButton & {
  label: string;
  icon?: Glyph;
  lead?: ReactNode;
  trail?: ReactNode;
  size?: "sm" | "md";
}) {
  return (
    <button
      type="button"
      aria-current={selected ? true : undefined}
      className={cx(
        "flex w-full shrink-0 items-center gap-2 rounded-md px-2 text-left",
        size === "sm" ? "h-6" : "h-[30px]",
        ROW_STATE,
        className,
      )}
      {...rest}
    >
      {lead ?? (icon ? <GlyphIcon glyph={icon} size={14} className={selected ? "text-text-primary" : "text-text-muted"} /> : null)}
      <span
        className={cx(
          "min-w-0 flex-1 truncate",
          size === "sm" ? "type-small" : selected ? "type-body-medium" : "type-body",
          selected ? "text-text-primary" : "text-text-muted",
        )}
      >
        {label}
      </span>
      {trail}
    </button>
  );
}

/** Overline group label in Files-style sidebars and list headers (11 medium, 6% tracking, faint). */
export function Overline({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx("type-overline block text-text-faint", className)}>{children}</span>;
}

/**
 * Icon segmented control (Files view switcher 3151:102718): sunken track, 26x20 segments,
 * the selected one lifts to the base surface. Arrow keys move the choice.
 */
export function IconSegmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; icon: LucideIcon }>;
  onChange(next: T): void;
  label: string;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const at = options.findIndex((option) => option.value === value);
    const next = options[(at + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length];
    if (next) onChange(next.value);
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="inline-flex shrink-0 rounded-md bg-surface-sunken p-0.5">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.label}
            title={option.label}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cx(
              "flex h-5 w-[26px] items-center justify-center rounded-sm",
              selected ? "bg-surface-base text-text-primary" : "text-text-muted hover:text-text-primary",
            )}
          >
            <Icon icon={option.icon} size={14} />
          </button>
        );
      })}
    </div>
  );
}

/** A column of a Files list: header label and fixed width (the name column flexes). */
export interface FileColumn { id: string; label: string; width: number }

/** Files list header (3151:102551): overline labels, hairline below. Name column first. */
export function FileListHeader({ columns, nameLabel = "Name" }: { columns: readonly FileColumn[]; nameLabel?: string }) {
  return (
    <div role="row" className="flex h-[27px] shrink-0 items-center gap-2.5 border-b border-border-default px-3">
      <span role="columnheader" className="type-overline min-w-0 flex-1 text-text-faint">{nameLabel}</span>
      {columns.map((column) => (
        <span key={column.id} role="columnheader" className="type-overline shrink-0 text-text-faint" style={{ width: column.width }}>{column.label}</span>
      ))}
    </div>
  );
}

/**
 * Files list row (3151:102559): 28px, 16px icon, name (12 medium, primary), optional dot (tag or
 * unsaved), then muted cells. Selected = soft fill. A real `row` with `aria-selected`.
 */
export function FileRow({ icon, name, dot, cells, columns, selected = false, className, ...rest }: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  icon: LucideIcon;
  name: string;
  dot?: ReactNode;
  cells: readonly string[];
  columns: readonly FileColumn[];
  selected?: boolean;
}) {
  return (
    <div
      role="row"
      aria-selected={selected}
      className={cx("flex h-7 shrink-0 cursor-default items-center gap-2.5 px-3 outline-none hover:bg-sidebar-hover aria-selected:bg-sidebar-selected focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset", className)}
      {...rest}
    >
      <span role="gridcell" className="flex min-w-0 flex-1 items-center gap-2.5">
        <Icon icon={icon} size={16} className="text-text-muted" />
        <span className="type-small-medium min-w-0 max-w-[220px] truncate text-text-primary">{name}</span>
        {dot}
      </span>
      {columns.map((column, index) => (
        <span key={column.id} role="gridcell" className="type-small shrink-0 truncate text-text-muted" style={{ width: column.width }}>{cells[index] ?? ""}</span>
      ))}
    </div>
  );
}

/** Via chip (Browser 3149:103656): which computer a tab's network runs through. Info tint, full radius. */
export function ViaChip({ icon, label, className }: { icon: LucideIcon; label: string; className?: string }) {
  return (
    <span className={cx("type-caption-medium inline-flex shrink-0 items-center gap-1 rounded-full bg-tint-info px-1.5 py-0.5 text-tint-text-info", className)}>
      <Icon icon={icon} size={12} />
      {label}
    </span>
  );
}

/**
 * Chip button (Office suggestion chips and Sources 3166:134394): hairline, full radius, 12px icon.
 * `selected` takes the soft fill with a ring border. `weight` medium for Sources, regular for suggestions.
 */
export function ChipButton({ icon, lead, label, selected, weight = "regular", className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon?: LucideIcon;
  lead?: ReactNode;
  label: string;
  selected?: boolean;
  weight?: "regular" | "medium";
}) {
  return (
    <button
      type="button"
      aria-pressed={selected === undefined ? undefined : selected}
      className={cx(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-text-primary",
        weight === "medium" ? "type-small-medium" : "type-small",
        selected ? "border-ring bg-sidebar-selected" : "border-border-default hover:bg-surface-hover",
        className,
      )}
      {...rest}
    >
      {lead ?? (icon ? <Icon icon={icon} size={12} /> : null)}
      {label}
    </button>
  );
}

const DOC_LINES = [0.6, 0.8, 0.73, 0.84, 0.53, 0.8, 0.67];

/**
 * Document / sheet thumbnail (Office 3166:134394 "Thumb"): a page on the sunken well. `doc` draws
 * a heading line and text lines, `sheet` a grid with the selected range tinted. Decorative.
 */
export function DocThumb({ kind, size = "md", className }: { kind: "doc" | "sheet"; size?: "sm" | "md" | "lg"; className?: string }) {
  const well = size === "lg" ? "h-[210px]" : size === "md" ? "h-[140px]" : "h-[106px]";
  const page = size === "lg" ? { w: 150, h: 190 } : size === "md" ? { w: 96, h: 122 } : { w: 72, h: 92 };
  return (
    <span aria-hidden className={cx("flex w-full items-center justify-center overflow-hidden rounded-lg bg-surface-sunken", well, className)}>
      {kind === "doc" ? (
        <span className="flex flex-col gap-[5px] rounded-[3px] border border-border-default bg-surface-base px-2.5 py-3" style={{ width: page.w, height: page.h }}>
          {DOC_LINES.map((ratio, index) => (
            <span key={index} className={cx("h-[3px] rounded-[1.5px]", index === 0 ? "bg-status-info" : "bg-border-strong")} style={{ width: Math.round((page.w - 20) * ratio) }} />
          ))}
        </span>
      ) : (
        <span className="grid grid-cols-6 border-t border-l border-border-strong bg-surface-base" style={{ width: Math.round(page.h * 1.6), height: page.h }}>
          {Array.from({ length: 48 }, (_, index) => {
            const row = Math.floor(index / 6);
            const col = index % 6;
            return <span key={index} className={cx("border-r border-b border-border-strong", row >= 2 && row <= 3 && col >= 1 && col <= 2 && "bg-tint-done")} />;
          })}
        </span>
      )}
    </span>
  );
}

/** File card (Office Recent 3166:134394 "File / …"): 200px card, thumbnail, name (12 medium), meta (11 muted). */
export function FileCard({ kind, name, meta, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  kind: "doc" | "sheet";
  name: string;
  meta: string;
}) {
  return (
    <button
      type="button"
      className={cx("flex w-[200px] shrink-0 flex-col gap-2 rounded-lg border border-border-default bg-surface-base p-2 text-left hover:border-border-strong", className)}
      {...rest}
    >
      <DocThumb kind={kind} />
      <span className="type-small-medium w-full truncate text-text-primary">{name}</span>
      <span className="type-caption w-full truncate text-text-muted">{meta}</span>
    </button>
  );
}

/** Outline row (Office Pinned 3166:134394): hairline row, 12px icon, name (12 medium), meta (11 muted). */
export function OutlineRow({ icon, label, meta, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: LucideIcon;
  label: string;
  meta?: string;
}) {
  return (
    <button
      type="button"
      className={cx("flex w-full items-center gap-2 rounded-md border border-border-default px-2.5 py-2 text-left hover:bg-surface-hover", className)}
      {...rest}
    >
      <Icon icon={icon} size={12} className="text-text-muted" />
      <span className="type-small-medium min-w-0 flex-1 truncate text-text-primary">{label}</span>
      {meta ? <span className="type-caption shrink-0 text-text-muted">{meta}</span> : null}
    </button>
  );
}
