import type { ComponentProps, ReactNode } from "react";

type FileGalleryProps = Omit<ComponentProps<"div">, "role" | "className"> & {
  readonly label: string;
  readonly children: ReactNode;
  readonly grouped?: boolean;
};

const FileGallery = ({ label, children, grouped = false, ...props }: FileGalleryProps) => (
  <div
    role="listbox"
    aria-label={label}
    aria-orientation="horizontal"
    className={
      grouped
        ? "flex min-h-0 flex-1 flex-col overflow-y-auto outline-none"
        : "grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(280px,1fr))] content-start items-start gap-4 overflow-y-auto p-5 outline-none"
    }
    {...props}
  >
    {children}
  </div>
);

type FileCardProps = {
  readonly id: string;
  readonly path: string;
  readonly kind: string;
  readonly name: string;
  readonly selected: boolean;
  readonly draggable?: boolean;
  readonly dropTarget?: boolean;
  readonly children: ReactNode;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
};

const FileCard = ({
  id,
  path,
  kind,
  name,
  selected,
  draggable = false,
  dropTarget = false,
  children,
  onSelect,
  onOpen,
}: FileCardProps) => (
  <div
    id={id}
    role="option"
    aria-selected={selected}
    data-path={path}
    draggable={draggable}
    data-drop-target={dropTarget ? "" : undefined}
    onClick={onSelect}
    onDoubleClick={onOpen}
    className="flex min-w-0 scroll-my-4 flex-col gap-2.5 rounded-lg border border-border bg-card p-3 select-none hover:border-input aria-selected:border-ring aria-selected:ring-1 aria-selected:ring-ring data-drop-target:bg-accent"
  >
    <p className="truncate text-small text-foreground">
      <span className="text-muted-foreground">{kind} · </span>
      <span className="font-medium">{name}</span>
    </p>
    <div className="pointer-events-none flex min-h-24 min-w-0 flex-col">{children}</div>
  </div>
);

export { FileCard, FileGallery };
