import { useEffect, useState } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { Button, Dialog, Field, Input, Select } from "@matrix-os/studio-ui";
import { openNote } from "./actions";
import { brainApi, BrainApiError } from "./api";
import { newNotePath } from "./markdown";
import { useBrain } from "./store";

interface NewNoteState { open: boolean; folder: string; show(folder: string): void; hide(): void }
export const useNewNote = create<NewNoteState>((set) => ({
  open: false,
  folder: "Inbox",
  show: (folder) => set({ open: true, folder }),
  hide: () => set({ open: false }),
}));

/** New note: a name and a folder; creates the Markdown file (never over an existing one) and opens it to edit. */
export function NewNoteDialog() {
  const client = useClient();
  const { open, folder: initialFolder, hide } = useNewNote();
  const root = useBrain((state) => state.dirs[""]);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState(initialFolder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setName(""); setFolder(initialFolder); setError(null); } }, [open, initialFolder]);

  const folders = ["", ...(root ?? []).filter((entry) => entry.kind === "folder").map((entry) => entry.path)];
  const path = newNotePath(folder, name);
  const create = async () => {
    if (!path || busy) return;
    setBusy(true);
    setError(null);
    try {
      const title = name.trim();
      await brainApi.save(path, `# ${title}\n\n`, null);
      await Promise.all([useBrain.getState().loadDir(folder), folder ? useBrain.getState().loadDir("") : null]);
      if (folder && !useBrain.getState().expanded.includes(folder)) useBrain.getState().toggle(folder);
      openNote(shellContext(client), path, { edit: true });
      hide();
    } catch (failure: unknown) {
      const status = failure instanceof BrainApiError ? failure.status : 0;
      setError(status === 409 ? "A note with that name is already there." : status === 400 ? "That name can’t be used." : "Couldn’t create it. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={hide}
      title="New note"
      width={420}
      footer={(
        <>
          <Button variant="ghost" onClick={hide}>Cancel</Button>
          <Button variant="primary" disabled={!path} loading={busy} onClick={() => void create()}>Create</Button>
        </>
      )}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <Field label="Name">{(id) => <Input id={id} value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="Trip to Lisbon" data-autofocus />}</Field>
        <Field label="Folder">{() => (
          <Select label="Folder" value={folder} onChange={setFolder} options={folders.map((value) => ({ value, label: value || "Vault root" }))} />
        )}</Field>
        {error ? <span role="alert" className="type-small text-tint-text-failed">{error}</span> : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
