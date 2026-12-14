import { ChevronRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

const FileColumns = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div role="group" aria-label={label} className="flex min-h-0 min-w-0 flex-1 snap-x overflow-x-auto overflow-y-hidden">
    {children}
  </div>
);

type FileColumnProps = Omit<ComponentProps<"div">, "role" | "className"> & {
  readonly label: string;
  readonly children: ReactNode;
};

const FileColumn = ({ label, children, ...props }: FileColumnProps) => (
  <div
    role="listbox"
    aria-label={label}
    className="flex w-55 shrink-0 snap-start flex-col overflow-y-auto border-r border-border pb-2 outline-none"
    {...props}
  >
    {children}
  </div>
);

type FileColumnRowProps = {
  readonly id: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly folder: boolean;
  readonly selected: boolean;
  readonly dimmed?: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
};

const FileColumnRow = ({ id, icon, name, folder, selected, dimmed = false, onSelect, onOpen }: FileColumnRowProps) => (
  <div
    id={id}
    role="option"
    aria-selected={selected}
    onClick={onSelect}
    onDoubleClick={onOpen}
    data-dimmed={dimmed ? "" : undefined}
    className="flex h-7 shrink-0 scroll-my-1 items-center gap-2 px-2.5 text-small text-foreground select-none hover:bg-accent aria-selected:bg-sidebar-selected data-dimmed:opacity-60 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
  >
    {icon}
    <span className="min-w-0 flex-1 truncate">{name}</span>
    {folder ? (
      <span aria-hidden="true" className="grid size-3 shrink-0 place-items-center text-muted-foreground">
        <ChevronRight className="size-3" />
      </span>
    ) : null}
  </div>
);

export { FileColumn, FileColumnRow, FileColumns };
