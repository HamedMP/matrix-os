import { computerOf } from "./paths";
import type { FileEntry } from "@mos/contracts";
import { AlertDialog } from "@mos/ui/components/alert-dialog";

type TrashDialogProps = {
  readonly entries: readonly FileEntry[];
  readonly onCancel: () => void;
  readonly onConfirm: (entries: readonly FileEntry[]) => void;
};

const describe = (entries: readonly FileEntry[]) => {
  const [first] = entries;
  if (entries.length !== 1 || first === undefined) return { name: `${entries.length} items`, what: "They" };
  return { name: `“${first.name}”`, what: first.kind === "folder" ? "The folder and everything in it" : "It" };
};

export const TrashDialog = ({ entries, onCancel, onConfirm }: TrashDialogProps) => {
  const { name, what } = describe(entries);
  return (
    <AlertDialog
      open={entries.length > 0}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={`Move ${name} to the Trash?`}
      description={
        computerOf(entries[0]?.path ?? "")
          ? `${what} moves to ~/.Trash on the remote computer.`
          : `${what} leaves this folder. You can put it back from your computer's Trash until you empty it.`
      }
      confirmLabel="Move to Trash"
      onConfirm={() => onConfirm(entries)}
    />
  );
};
