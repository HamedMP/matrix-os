import { Button } from "@mos/ui/components/button";
import { Dialog } from "@mos/ui/components/dialog";

type DiscardDialogProps = {
  readonly open: boolean;
  readonly name: string;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
};

export const DiscardDialog = ({ open, name, saving, onCancel, onDiscard, onSave }: DiscardDialogProps) => (
  <Dialog
    open={open}
    onOpenChange={(next) => {
      if (!next) onCancel();
    }}
    title={`Save changes to ${name}?`}
  >
    <p className="text-body text-muted-foreground">Your changes are lost if you close without saving.</p>
    <div className="mt-4 flex items-center gap-2">
      <Button variant="ghost" size="md" onClick={onDiscard}>
        Don't save
      </Button>
      <span className="flex-1" />
      <Button size="md" onClick={onCancel}>
        Cancel
      </Button>
      <Button variant="primary" size="md" disabled={saving} onClick={onSave}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  </Dialog>
);
