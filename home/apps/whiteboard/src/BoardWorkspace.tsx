import type { WhiteboardDraftApi, WhiteboardDraftHeader } from "@matrix-os/contracts/whiteboard-drafts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown, ImagePlus, Pencil, Plus, Trash2 } from "lucide-react";
import { BoardEditor, type BoardEditorHandle } from "./BoardEditor";
import { useBoardWorkspace } from "./use-board-workspace";

type Database = NonNullable<NonNullable<Window["MatrixOS"]>["db"]>;

export function BoardWorkspace({ db, draftApi }: { db: Database; draftApi?: WhiteboardDraftApi }) {
  const workspace = useBoardWorkspace(db, draftApi);
  const { board, boards, busy, conflict, error, status } = workspace;
  const active = boards.find(({ id }) => id === board?.id);
  const name = active?.name ?? workspace.boardName;
  const [showBoards, setShowBoards] = useState(false);
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  const [discardDraft, setDiscardDraft] = useState<WhiteboardDraftHeader | null>(null);
  const editor = useRef<BoardEditorHandle>(null);

  return <main className="wb-studio" onKeyDown={(event) => {
    if (event.key === "Escape" && showBoards) setShowBoards(false);
  }}>
    <div className="wb-studio__bar">
      <button type="button" className="wb-action wb-action--ghost wb-studio__board"
        aria-expanded={showBoards} aria-controls="whiteboard-boards"
        onClick={() => setShowBoards((value) => !value)}>
        <span>{board ? name : "Boards"}</span><ChevronDown aria-hidden="true" size={16} />
      </button>
      <div className="wb-studio__actions">
        <button className="wb-tool" type="button" aria-label="New board" title="New board"
          disabled={busy} onClick={workspace.create}><Plus size={18} /></button>
        {board && <button className="wb-tool" type="button" aria-label="Insert image" title="Insert image"
          disabled={busy} onClick={() => editor.current?.insertImage()}><ImagePlus size={18} /></button>}
        {active && <button className="wb-tool" type="button" aria-label="Rename board" title="Rename board"
          disabled={busy} onClick={() => { setAction("rename"); }}><Pencil size={17} /></button>}
        {active && <button className="wb-tool" type="button" aria-label="Delete board" title="Delete board"
          disabled={busy} onClick={() => setAction("delete")}><Trash2 size={17} /></button>}
      </div>
      <span className="wb-studio__status" role="status">
        {status === "pending" && "Unsaved"}
        {status === "saving" && "Saving…"}
        {status === "saved" && "Saved"}
        {status === "local" && "Saved on this device"}
        {status === "error" && "Save failed"}
      </span>
      {status === "local" && !error && <button className="wb-action" type="button"
        onClick={() => { void workspace.retry(); }}>Retry save</button>}
    </div>
    {showBoards && <nav id="whiteboard-boards" className="wb-studio__boards" aria-label="Boards">
      {boards.map((item) => <button type="button" key={item.id} aria-current={item.id === board?.id ? "page" : undefined}
        disabled={busy} onClick={() => { workspace.open(item.id); setShowBoards(false); }}>{item.name}</button>)}
      {workspace.hasMore && <button type="button" onClick={workspace.loadMore}>Load more</button>}
      {workspace.deviceDrafts.length > 0 && <div className="wb-studio__drafts">
        <h2>Device drafts</h2>
        {workspace.deviceDrafts.map((draft) => <div key={draft.draftId}>
          <button type="button" disabled={busy}
            onClick={() => { workspace.restoreDeviceDraft(draft.draftId); setShowBoards(false); }}>
            Recover {draft.name}
          </button>
          <button type="button" aria-label={`Discard draft of ${draft.name}`} disabled={busy}
            onClick={() => { setDiscardDraft(draft); setShowBoards(false); }}><Trash2 size={14} /></button>
        </div>)}
      </div>}
    </nav>}
    {board ? <BoardEditor ref={editor} key={board.editorId} board={board} name={name} busy={busy}
      onChange={workspace.change} onImport={workspace.importBoard} onError={workspace.reportError} />
      : <div className="wb-studio__empty">
        {busy ? "Opening your boards…" : <button className="wb-action" type="button" onClick={workspace.create}>Create a board</button>}
      </div>}
    {error && <div className="wb-studio__error" role="alert">
      <span>{error}</span>
      {(status === "error" || status === "local") && !conflict && <button className="wb-action" type="button" onClick={() => { void workspace.retry(); }}>Retry save</button>}
      {conflict && <button className="wb-action" type="button" onClick={workspace.recoverCopy}>Save recovered copy</button>}
    </div>}
    {action && active && <BoardDialog action={action} name={name} busy={busy} error={error}
      dismiss={() => setAction(null)}
      confirm={(value) => action === "rename" ? workspace.rename(active.id, value) : workspace.remove(active.id)} />}
    {discardDraft && <BoardDialog action="discard" name={discardDraft.name} busy={busy} error={error}
      dismiss={() => setDiscardDraft(null)} confirm={() => workspace.discardDeviceDraft(discardDraft)} />}
  </main>;
}

function BoardDialog({ action, name, busy, error, dismiss, confirm }: {
  action: "rename" | "delete" | "discard";
  name: string;
  busy: boolean;
  error: string | null;
  dismiss: () => void;
  confirm: (value: string) => Promise<boolean>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(name);
  const renaming = action === "rename";
  const title = { rename: "Rename board", delete: "Delete board?", discard: "Discard device draft?" }[action];
  const button = { rename: "Save name", delete: "Delete board", discard: "Discard draft" }[action];

  useEffect(() => {
    if (modal.current && !modal.current.open) modal.current.showModal();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "cancel") return;
    event.preventDefault();
    if (await confirm(value)) dismiss();
  }

  return <dialog ref={modal} className="wb-studio__dialog" onClose={dismiss}
    aria-label={title}>
    <form method="dialog" onSubmit={(event) => { void handleSubmit(event); }}>
      <h2>{title}</h2>
      {renaming
        ? <input aria-label="Board name" value={value} maxLength={120} onChange={(event) => setValue(event.target.value)} />
        : <p>{action === "discard" ? `The local draft of ${name} will be removed.` : `${name} and its images will be deleted.`}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="wb-studio__dialog-actions">
        <button className="wb-action" value="cancel" type="submit">Cancel</button>
        <button className="wb-action" value="confirm" type="submit" disabled={busy}>{button}</button>
      </div>
    </form>
  </dialog>;
}
