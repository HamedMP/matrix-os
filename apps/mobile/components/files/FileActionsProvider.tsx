import { useCallback, useRef, useState, type ReactNode } from "react";

import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useAccountToasts } from "@/lib/account-toasts";
import { canChangeFile, fileName } from "@/lib/computer-files";
import { parentFolder } from "@/lib/queries/file-directory-cache";
import { useFileChanges, type FileChangeFailure, type HomeFile } from "@/lib/queries/use-file-changes";
import { isValidNewFileEntryName } from "@/lib/requests";
import type { TrashReceipt } from "@/lib/requests/file-changes";
import { showUndoToast } from "@/lib/undo-toast";

import { FileMenuContext, type AfterFileChange, type FileMenuFor } from "./file-menu";

const NAME_MAX = 255;

/** `opened` is the file that was there when the dialog opened: the one that the person is asked about. */
type FileDialog = { file: HomeFile; opened: Promise<HomeFile>; after: AfterFileChange; error: string | null }
  & ({ type: "rename"; name: string } | { type: "trash" });

const noun = ({ type }: HomeFile) => (type === "directory" ? "folder" : "file");

function failureMessage(change: FileDialog["type"], file: HomeFile, reason: FileChangeFailure): string {
  const what = `This ${noun(file)}`;
  if (reason === "missing") return `${what} is no longer there.`;
  if (reason === "replaced") {
    return `${what} changed on your computer, so it was not ${change === "rename" ? "renamed" : "moved to Trash"}. Check it and try again.`;
  }
  if (reason === "taken") return "An item with this name already exists.";
  if (reason === "refused") return change === "rename" ? `${what} cannot be renamed here.` : `${what} cannot be moved to Trash here.`;
  const tried = change === "rename" ? `rename this ${noun(file)}` : `move this ${noun(file)} to Trash`;
  return `Could not ${tried}. Check your connection and try again.`;
}

/**
 * What a person can do with the files and folders of their home, for the lists
 * and the open file inside it: the dialogs that ask first, and what is said
 * once it is done. The file browser covers the tabs, and a dialog shows only
 * over the screens that hold it, so each of the two has its own. A dialog and
 * what is said are for the account and computer the file is on, and go with them.
 */
export function FileActionsProvider({ children }: { children: ReactNode }) {
  const { identify, isTaken, rename, moveToTrash, restore } = useFileChanges();
  const [dialog, setDialog] = useState<FileDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const { scope, isCurrent, showToast } = useAccountToasts();
  const [dialogScope, setDialogScope] = useState(scope);
  if (dialogScope !== scope) {
    setDialogScope(scope);
    setDialog(null);
  }
  const running = useRef(false);

  const menuFor = useCallback<FileMenuFor>((file, after = {}) => (canChangeFile(file.path) ? [
    {
      id: "item",
      key: "rename",
      label: "Rename",
      systemImage: "pencil",
      onSelect: () => setDialog({ type: "rename", file, opened: identify(file), after, name: fileName(file.path), error: null }),
    },
    {
      id: "item",
      key: "trash",
      label: "Move to Trash",
      systemImage: "trash",
      destructive: true,
      onSelect: () => setDialog({ type: "trash", file, opened: identify(file), after, error: null }),
    },
  ] : []), [identify]);

  const undo = async (file: HomeFile, receipt: TrashReceipt) => {
    const result = await restore(file, receipt);
    if (result.ok) showToast("Restored from Trash");
    else if (result.reason === "taken") showToast("The original location is occupied or unavailable.", "error");
    else if (result.reason === "missing") showToast(`This ${noun(file)} is no longer in Trash.`, "error");
    else {
      // The phone has no other way to bring it back.
      showToast("Could not restore from Trash.", "error", {
        durationMs: 10_000,
        action: { label: "Try again", onPress: () => void undo(file, receipt) },
      });
    }
  };

  /** Shows why it did not work: in the dialog when another try can help, or else in its place. */
  const fail = (asked: FileDialog, reason: FileChangeFailure) => {
    const message = failureMessage(asked.type, asked.file, reason);
    if (reason !== "missing" && reason !== "replaced") return setDialog({ ...asked, error: message });
    setDialog(null);
    showToast(message, "error");
  };

  /** Runs a change once, however often its button is pressed. */
  const run = async (change: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await change();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const confirmRename = (asked: FileDialog & { type: "rename" }) => {
    const { file, after } = asked;
    const name = asked.name.trim();
    if (name === fileName(file.path)) return setDialog(null);
    const folder = parentFolder(file.path);
    const to = folder ? `${folder}/${name}` : name;
    if (!isValidNewFileEntryName(name) || name.includes("\\")) {
      return setDialog({ ...asked, error: "Enter a valid name without slashes or control characters." });
    }
    if (!canChangeFile(to)) return setDialog({ ...asked, error: "This name is reserved. Choose another one." });
    if (isTaken(to)) return fail(asked, "taken");
    void run(async () => {
      const result = await rename(await asked.opened, to);
      if (!isCurrent()) return;
      if (!result.ok) return fail(asked, result.reason);
      setDialog(null);
      after.onRenamed?.(to);
      showToast(file.type === "directory" ? "Folder renamed" : "File renamed");
    });
  };

  const confirmTrash = (asked: FileDialog) => run(async () => {
    const { file, opened, after } = asked;
    const result = await moveToTrash(await opened);
    if (!isCurrent()) return;
    if (!result.ok) return fail(asked, result.reason);
    const receipt = result.value;
    setDialog(null);
    after.onTrashed?.();
    if (receipt) await showUndoToast(showToast, "Moved to Trash", () => void undo(file, receipt));
    else showToast("Moved to Trash");
  });

  return (
    <FileMenuContext value={menuFor}>
      {children}
      <FileChangeDialog
        // It keeps what it last asked about while it fades away: not for the next account.
        key={scope}
        dialog={dialog}
        busy={busy}
        onChangeName={(name) => setDialog((current) => (current?.type === "rename" ? { ...current, name, error: null } : current))}
        onCancel={() => setDialog(null)}
        onConfirm={(asked) => void (asked.type === "rename" ? confirmRename(asked) : confirmTrash(asked))}
      />
    </FileMenuContext>
  );
}

function FileChangeDialog({ dialog, busy, onChangeName, onCancel, onConfirm }: {
  dialog: FileDialog | null;
  busy: boolean;
  onChangeName: (name: string) => void;
  onCancel: () => void;
  onConfirm: (dialog: FileDialog) => void;
}) {
  // What it last asked about, kept while it fades away.
  const [shown, setShown] = useState(dialog);
  if (dialog && dialog !== shown) setShown(dialog);
  const drawn = dialog ?? shown;
  if (!drawn) return null;
  const { file, error } = drawn;
  const quoted = `“${fileName(file.path)}”`;
  const renaming = drawn.type === "rename";

  return (
    <ConfirmDialog
      visible={dialog !== null}
      title={renaming ? `Rename ${noun(file)}` : `Move ${noun(file)} to Trash?`}
      message={renaming
        ? `Enter a new name for ${quoted}.`
        : `${quoted}${file.type === "directory" ? " and its contents" : ""} will move to Trash. You can undo this right after, or restore it later from Trash on desktop.`}
      confirmLabel={renaming ? "Save" : "Move to Trash"}
      dismissAccessibilityLabel="Close dialog"
      destructive={!renaming}
      busy={busy}
      error={error}
      field={renaming ? {
        accessibilityLabel: "New name",
        value: drawn.name,
        onChangeText: onChangeName,
        maxLength: NAME_MAX,
        selectTo: stemLength(drawn.name, file),
      } : undefined}
      onCancel={onCancel}
      onConfirm={() => { if (dialog && !busy) onConfirm(dialog); }}
    />
  );
}

/** A new name mostly replaces what comes before the extension, which says how the file opens. */
function stemLength(name: string, { type }: HomeFile): number {
  const dot = name.lastIndexOf(".");
  return type === "file" && dot > 0 ? dot : name.length;
}
