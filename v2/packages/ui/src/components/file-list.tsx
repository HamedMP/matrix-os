import type { ComponentProps, ReactNode } from "react";

import { cn } from "../lib/utils";

const columns = {
  kind: "hidden w-22.5 shrink-0 truncate @lg:block",
  size: "hidden w-17.5 shrink-0 tabular-nums @md:block",
  modified: "w-27.5 shrink-0 truncate tabular-nums",
};

type FileListProps = Omit<ComponentProps<"div">, "role" | "className"> & {
  readonly label: string;
  readonly children: ReactNode;
};

const FileList = ({ label, children, ...props }: FileListProps) => (
  <div className="@container flex min-h-0 flex-1 flex-col">
    <div
      aria-hidden="true"
      className="flex shrink-0 items-center gap-2.5 border-b border-border px-3 py-1.5 text-caption font-medium tracking-wider text-faint-foreground uppercase select-none"
    >
      <span className="min-w-0 flex-1">Name</span>
      <span className={columns.kind}>Kind</span>
      <span className={columns.size}>Size</span>
      <span className={columns.modified}>Modified</span>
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

export { FileList, FileRow };
