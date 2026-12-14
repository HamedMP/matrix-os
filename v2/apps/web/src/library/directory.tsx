import type { DeletedItem } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import { ContextMenu } from "@mos/ui/components/context-menu";
import { DirectoryList, DirectoryNotice, DirectoryRow } from "@mos/ui/components/directory-list";
import { IconButton } from "@mos/ui/components/icon-button";
import { Pencil, Trash2, Undo2, X } from "lucide-react";
import { Fragment, useRef, useState, type ComponentProps, type ReactNode } from "react";

type Row = { readonly key: string; readonly node: ReactNode };

const DeletedRow = ({ name, onUndo, onDismiss }: { name: string; onUndo: () => void; onDismiss: () => void }) => (
  <DirectoryNotice>
    <Trash2 aria-hidden="true" />
    <span role="status" className="min-w-0 flex-1 truncate">
      Deleted {name}
    </span>
    <Button variant="ghost" onClick={onUndo}>
      <Undo2 />
      Undo
    </Button>
    <IconButton size="sm" label="Dismiss" icon={<X />} onClick={onDismiss} />
  </DirectoryNotice>
);

type EntryProps = {
  readonly row: Omit<ComponentProps<typeof DirectoryRow>, "actions">;
  readonly onEdit: (anchor: Element) => void;
  readonly onDelete: () => void;
};

export const Entry = ({ row, onEdit, onDelete }: EntryProps) => {
  const entry = useRef<HTMLDivElement>(null);
  const edit = () => {
    if (entry.current) onEdit(entry.current);
  };
  return (
    <div ref={entry}>
      <ContextMenu
        actions={[
          { id: "edit", label: "Edit…", icon: <Pencil />, onSelect: edit },
          { id: "delete", label: "Delete…", icon: <Trash2 />, tone: "danger", onSelect: onDelete },
        ]}
      >
        <DirectoryRow
          {...row}
          actions={
            <>
              <IconButton size="sm" label={`Edit ${row.label}`} icon={<Pencil />} onClick={edit} />
              <IconButton size="sm" label={`Delete ${row.label}`} icon={<Trash2 />} onClick={onDelete} />
            </>
          }
        />
      </ContextMenu>
    </div>
  );
};

type DirectoryProps = {
  readonly title: string;
  readonly columns: readonly [string, string, string, string, string];
  readonly rows: readonly Row[];
  readonly deleted: { readonly index: number; readonly name: string } | undefined;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
  readonly create: ReactNode;
  readonly empty: ReactNode;
  readonly tools?: ReactNode;
  readonly emptyResults?: ReactNode;
  readonly total?: number;
  readonly children?: ReactNode;
};

export const Directory = ({
  title,
  columns,
  rows,
  deleted,
  onUndo,
  onDismiss,
  create,
  empty,
  tools,
  emptyResults,
  total = rows.length,
  children,
}: DirectoryProps) => {
  const items = [...rows];
  if (deleted) {
    const node = <DeletedRow name={deleted.name} onUndo={onUndo} onDismiss={onDismiss} />;
    items.splice(Math.min(deleted.index, items.length), 0, { key: "deleted", node });
  }
  const isEmpty = total === 0 && !deleted;
  return (
    <div className={`flex min-h-full flex-col px-6 pb-12 ${tools === undefined ? "pt-8" : "pt-5"}`}>
      <div className={`mx-auto flex w-full flex-1 flex-col ${tools === undefined ? "max-w-4xl gap-5" : "gap-4"}`}>
        <header className="flex h-control items-center gap-2.5">
          <h1 className="text-title text-balance">{title}</h1>
          {isEmpty ? null : <span className="text-small text-muted-foreground tabular-nums">{total}</span>}
          <span className="flex-1" />
          {isEmpty ? null : create}
        </header>
        {tools}
        {isEmpty ? (
          <div className="flex flex-1 items-center justify-center pb-24">{empty}</div>
        ) : (
          <DirectoryList label={title} columns={columns}>
            {items.length === 0 ? emptyResults : null}
            {items.map((item) => (
              <Fragment key={item.key}>{item.node}</Fragment>
            ))}
          </DirectoryList>
        )}
      </div>
      {children}
    </div>
  );
};

export const useDismissable = (lastDeleted: DeletedItem | null) => {
  const [dismissed, setDismissed] = useState<DeletedItem | null>(null);
  return [lastDeleted === dismissed ? null : lastDeleted, () => setDismissed(lastDeleted)] as const;
};
