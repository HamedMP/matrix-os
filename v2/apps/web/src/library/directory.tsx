import type { DeletedItem } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { Trash2, Undo2, X } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";

type Row = { readonly key: string; readonly node: ReactNode };

const DeletedRow = ({ name, onUndo, onDismiss }: { name: string; onUndo: () => void; onDismiss: () => void }) => (
  <div className="flex h-row items-center gap-2 rounded-sm bg-muted px-2 text-muted-foreground" role="status">
    <Trash2 className="size-4 shrink-0" aria-hidden="true" />
    <span className="min-w-0 flex-1 truncate">Deleted {name}</span>
    <Button variant="ghost" onClick={onUndo}>
      <Undo2 />
      Undo
    </Button>
    <IconButton size="sm" label="Dismiss" icon={<X />} onClick={onDismiss} />
  </div>
);

type DirectoryProps = {
  readonly title: string;
  readonly rows: readonly Row[];
  readonly deleted: { readonly index: number; readonly name: string } | undefined;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
  readonly create: ReactNode;
  readonly empty: ReactNode;
};

export const Directory = ({ title, rows, deleted, onUndo, onDismiss, create, empty }: DirectoryProps) => {
  const items = [...rows];
  if (deleted) {
    const node = <DeletedRow name={deleted.name} onUndo={onUndo} onDismiss={onDismiss} />;
    items.splice(Math.min(deleted.index, items.length), 0, { key: "deleted", node });
  }
  const isEmpty = rows.length === 0 && !deleted;
  return (
    <div className="flex min-h-full flex-col gap-4 px-6 pt-3 pb-8">
      <header className="flex max-w-3xl items-center gap-2.5">
        <h1 className="text-title text-balance">{title}</h1>
        <span className="text-small text-faint-foreground tabular-nums">{rows.length}</span>
        <span className="flex-1" />
        {rows.length > 0 ? create : null}
      </header>
      {isEmpty ? (
        <div className="flex flex-1 items-center justify-center pb-16">{empty}</div>
      ) : (
        <div className="flex max-w-3xl flex-col gap-0.5">
          {items.map((item) => (
            <Fragment key={item.key}>{item.node}</Fragment>
          ))}
        </div>
      )}
    </div>
  );
};

export const useDismissable = (lastDeleted: DeletedItem | null) => {
  const [dismissed, setDismissed] = useState<DeletedItem | null>(null);
  return [lastDeleted === dismissed ? null : lastDeleted, () => setDismissed(lastDeleted)] as const;
};
