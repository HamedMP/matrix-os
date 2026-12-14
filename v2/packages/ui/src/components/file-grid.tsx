import type { ComponentProps, ReactNode } from "react";

type FileGridProps = Omit<ComponentProps<"div">, "role" | "className"> & {
  readonly label: string;
  readonly children: ReactNode;
  readonly grouped?: boolean;
};

const FileGrid = ({ label, children, grouped = false, ...props }: FileGridProps) => (
  <div
    role="listbox"
    aria-label={label}
    aria-orientation="horizontal"
    className={
      grouped
        ? "flex min-h-0 flex-1 flex-col overflow-y-auto outline-none"
        : "grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,150px)] content-start gap-2.5 overflow-y-auto p-4 outline-none"
    }
    {...props}
  >
    {children}
  </div>
);

type FileTileProps = {
  readonly id: string;
  readonly icon: ReactNode;
  readonly thumbnail?: ReactNode;
  readonly name: string;
  readonly selected: boolean;
  readonly dimmed?: boolean;
  readonly path?: string;
  readonly editor?: ReactNode;
  readonly draggable?: boolean;
  readonly dropTarget?: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
};

const FileTile = ({
  id,
  icon,
  thumbnail,
  name,
  selected,
  dimmed = false,
  path,
  editor,
  draggable = false,
  dropTarget = false,
  onSelect,
  onOpen,
}: FileTileProps) => (
  <div
    id={id}
    role="option"
    aria-selected={selected}
    title={name}
    data-path={path}
    draggable={draggable && editor === undefined}
    onClick={onSelect}
    onDoubleClick={editor === undefined ? onOpen : undefined}
    data-dimmed={dimmed ? "" : undefined}
    data-drop-target={dropTarget ? "" : undefined}
    className="group/tile flex h-32 w-37.5 scroll-my-4 flex-col items-center gap-1.5 p-2 select-none data-dimmed:opacity-60"
  >
    <span className="grid h-22.5 w-30 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground group-hover/tile:bg-accent group-aria-selected/tile:bg-sidebar-selected group-data-drop-target/tile:bg-accent group-data-drop-target/tile:ring-1 group-data-drop-target/tile:ring-ring [&>svg]:size-14">
      {thumbnail ?? icon}
    </span>
    {editor ?? (
      <span className="max-w-full truncate rounded-sm px-1 text-center text-small text-foreground group-aria-selected/tile:bg-sidebar-selected">
        {name}
      </span>
    )}
  </div>
);

export { FileGrid, FileTile };
