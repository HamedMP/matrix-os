import { ChevronDown, ChevronUp } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../lib/utils";

const columns = {
  kind: "hidden w-22.5 shrink-0 truncate @lg:block",
  size: "hidden w-17.5 shrink-0 tabular-nums @md:block",
  modified: "w-27.5 shrink-0 truncate tabular-nums",
};

type FileColumnKey = "name" | "kind" | "size" | "modified";
type FileListSort = { readonly key: FileColumnKey; readonly direction: "ascending" | "descending" };

const headings: readonly { readonly key: FileColumnKey; readonly label: string; readonly className: string }[] = [
  { key: "name", label: "Name", className: "min-w-0 flex-1" },
  { key: "kind", label: "Kind", className: columns.kind },
  { key: "size", label: "Size", className: columns.size },
  { key: "modified", label: "Modified", className: columns.modified },
];

type FileListProps = Omit<ComponentProps<"div">, "role" | "className"> & {
  readonly label: string;
  readonly children: ReactNode;
  readonly sort?: FileListSort;
  readonly onSort?: (key: FileColumnKey) => void;
};

const SortMark = ({ direction }: { readonly direction: FileListSort["direction"] }) =>
  direction === "ascending" ? (
    <ChevronUp aria-hidden="true" className="size-3 shrink-0" />
  ) : (
    <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
  );

const FileList = ({ label, children, sort, onSort, ...props }: FileListProps) => (
  <div className="@container flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 items-center gap-2.5 border-b border-border px-3 py-1.5 text-caption font-medium tracking-wider text-faint-foreground uppercase select-none">
      {headings.map((heading) => {
        const active = sort?.key === heading.key;
        return onSort === undefined ? (
          <span key={heading.key} aria-hidden="true" className={heading.className}>
            {heading.label}
          </span>
        ) : (
          <button
            key={heading.key}
            type="button"
            tabIndex={-1}
            aria-label={`Sort by ${heading.label.toLowerCase()}`}
            aria-pressed={active}
            onClick={() => onSort(heading.key)}
            className={cn(
              heading.className,
              "flex items-center gap-1 text-left uppercase outline-none hover:text-muted-foreground aria-pressed:text-muted-foreground",
            )}
          >
            <span className="truncate">{heading.label}</span>
            {active && sort ? <SortMark direction={sort.direction} /> : null}
          </button>
        );
      })}
    </div>
    <div role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto pb-2 outline-none" {...props}>
      {children}
    </div>
  </div>
);

type FileRowProps = {
  readonly id: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly kind: string;
  readonly size: string;
  readonly modified: string;
  readonly selected: boolean;
  readonly dimmed?: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
};

const FileRow = ({
  id,
  icon,
  name,
  kind,
  size,
  modified,
  selected,
  dimmed = false,
  onSelect,
  onOpen,
}: FileRowProps) => (
  <div
    id={id}
    role="option"
    aria-selected={selected}
    onClick={onSelect}
    onDoubleClick={onOpen}
    className={cn(
      "flex h-7 scroll-my-1 items-center gap-2.5 px-3 text-small text-muted-foreground select-none hover:bg-accent aria-selected:bg-sidebar-selected [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
      dimmed && "opacity-60",
    )}
  >
    {icon}
    <span className="min-w-0 flex-1 truncate font-medium text-foreground">{name}</span>
    <span className={columns.kind}>{kind}</span>
    <span className={columns.size}>{size}</span>
    <span className={columns.modified}>{modified}</span>
  </div>
);

export { FileList, FileRow, type FileColumnKey, type FileListSort };
