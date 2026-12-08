import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { NotebookPen } from "lucide-react";
import { BRAIN_VAULT_FOLDERS } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";
import { BrainStore, useBrainState, type BrainState } from "./brain-store.js";
import { BrainSidebar } from "./BrainSidebar.js";
import { EmptyVault } from "./EmptyVault.js";
import { NoteEditor } from "./NoteEditor.js";
import { BacklinksPane } from "./BacklinksPane.js";
import { SearchView } from "./SearchView.js";
import { AskView } from "./AskView.js";
import { DailyNote } from "./DailyNote.js";
import { CaptureOverlay } from "./CaptureOverlay.js";
import { localStamp, type BrainCaptureController, type CaptureControllerState } from "./capture-controller.js";
import type { CaptureQueueStorage } from "./capture-queue.js";
import { useBrainCapture } from "./use-brain-capture.js";
import { useDelayedFlag } from "./use-delayed-flag.js";
import "./brain.css";

export interface BrainSurfaceProps {
  /** A new client (new account or computer) starts a fresh store. */
  client: BrainClient;
  /** The computer this vault lives on, e.g. "Main computer". */
  computerName: string;
  /** Where unsent captures wait; IndexedDB by default. */
  captureStorage?: CaptureQueueStorage;
}

const NEW_NOTE_FOLDER: string = BRAIN_VAULT_FOLDERS.includes("Inbox") ? "Inbox" : "";

/** Brain · ~/brain: the vault tree, the note editor and their states. Shared by Web and Electron. */
export function BrainSurface({ client, computerName, captureStorage }: BrainSurfaceProps) {
  const [store, setStore] = useState<BrainStore | null>(null);
  useEffect(() => {
    const next = new BrainStore(client);
    setStore(next);
    void next.start();
    return () => {
      // Unsaved edits are sent before the store stops; nothing is dropped on close.
      void next.flush().finally(() => next.dispose());
    };
  }, [client]);
  if (!store) return <div className="mxb-root" aria-busy="true" />;
  return <BrainSurfaceView store={store} computerName={computerName} captureStorage={captureStorage} />;
}

function useClock(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function Notice({ title, body, alert, children }: { title: string; body: string; alert?: boolean; children?: ReactNode }) {
  return (
    <div className="mxb-empty" role={alert ? "alert" : undefined}>
      <h2 className="mxb-empty__title">{title}</h2>
      <p className="mxb-empty__body">{body}</p>
      {children && <div className="mxb-empty__actions">{children}</div>}
    </div>
  );
}

/** Loading, turned-off and failed states before the vault can show. Null once Brain is ready. */
function BrainGate({ state, name, onRetry }: { state: BrainState; name: string; onRetry(): void }) {
  const showSkeleton = useDelayedFlag(state.statusLoading);
  if (state.statusLoading) return <div className="mxb-root" aria-busy="true">{showSkeleton && <div className="mxb-skeleton" />}</div>;
  if (!state.available) {
    return <div className="mxb-root"><Notice title="Brain isn't turned on" body={`Brain isn't available on ${name} yet.`} /></div>;
  }
  return (
    <div className="mxb-root">
      <Notice title="Brain couldn't load" body={state.statusError ?? ""} alert>
        <button type="button" className="mxb-button" onClick={onRetry}>Try again</button>
      </Notice>
    </div>
  );
}

function EditorFor({ store, state, nowMs }: { store: BrainStore; state: BrainState; nowMs: number }) {
  const note = state.note;
  if (!note) return null;
  return (
    <NoteEditor
      path={note.path} draft={state.draft} updatedAt={state.savedAt ?? note.updatedAt}
      save={state.save} saveError={state.saveError} conflict={state.conflict} nowMs={nowMs}
      onChange={(text) => store.setDraft(text)}
      onSaveNow={() => void store.flush()}
      onKeepMine={() => void store.keepMine()}
      onUseTheirs={() => store.useTheirs()}
      onDelete={() => void store.deleteNote(note.path)}
      onRename={(name) => void store.renameNote(name)}
      onAsk={() => store.showAsk("", { kind: "note", path: note.path })}
    />
  );
}

interface MainPaneProps {
  store: BrainStore;
  state: BrainState;
  nowMs: number;
  creating: boolean;
  onNewNote(): void;
  onCapture(): void;
}

function BrainMainPane({ store, state, nowMs, creating, onNewNote, onCapture }: MainPaneProps) {
  const showSkeleton = useDelayedFlag(state.noteLoading);
  if (state.view === "search") {
    return <SearchView client={store.client} nowMs={nowMs} onOpenNote={(path) => void store.openNote(path)} onAsk={(question) => store.showAsk(question)} />;
  }
  if (state.view === "ask") {
    return (
      <AskView key={state.ask?.nonce ?? 0} client={store.client} nowMs={nowMs} initialQuestion={state.ask?.question}
        scope={state.ask?.scope} onOpenNote={(path) => void store.openNote(path)}
        onSearch={() => store.showSearch()} />
    );
  }
  if (state.view === "daily" && state.dailyDate) {
    const date = state.dailyDate;
    const editor = state.openPath === `Daily/${date}.md` ? <EditorFor store={store} state={state} nowMs={nowMs} /> : null;
    return (
      <DailyNote client={store.client} date={date} today={localStamp().localDate} changeSeq={state.changeSeq} editor={editor}
        onOpened={(path) => void store.openNote(path, "daily")} onOpenNote={(path) => void store.openNote(path)}
        onChangeDate={(next) => store.showDaily(next)} onCapture={onCapture} />
    );
  }
  if (state.status?.noteCount === 0 && !state.openPath) return <EmptyVault busy={creating} onStartWriting={onNewNote} />;
  const note = state.note;
  if (note && state.openPath) {
    return (
      <div className="mxb-main__split">
        <EditorFor store={store} state={state} nowMs={nowMs} />
        <BacklinksPane key={note.path} client={store.client} path={note.path} changeSeq={state.changeSeq}
          onOpenNote={(path) => void store.openNote(path)} />
      </div>
    );
  }
  if (state.noteLoading) return <div aria-busy="true" className="mxb-main__fill">{showSkeleton && <div className="mxb-skeleton" />}</div>;
  if (state.noteError) return <Notice title="This note couldn't open" body={state.noteError} alert />;
  return (
    <Notice title="Pick a note" body="Choose a note in the vault, or start a new one.">
      <button type="button" className="mxb-button" onClick={onNewNote} disabled={creating}>New note</button>
    </Notice>
  );
}

function CaptureToastView({ controller, state }: { controller: BrainCaptureController; state: CaptureControllerState }) {
  const toast = state.toast;
  if (!toast) return null;
  return (
    <div className={`mxb-toast${toast.kind === "error" || toast.kind === "full" ? " mxb-toast--error" : ""}`} role={toast.kind === "error" || toast.kind === "full" ? "alert" : "status"}>
      <span>{toast.text}</span>
      {toast.captureId
        ? <button type="button" className="mxb-toast__action" onClick={() => void controller.undo()}>Undo</button>
        : <button type="button" className="mxb-toast__action" onClick={() => controller.dismiss()}>OK</button>}
    </div>
  );
}

function BrainToasts({ store, state, children }: { store: BrainStore; state: BrainState; children?: ReactNode }) {
  return (
    <div className="mxb-toasts" aria-live="polite">
      {children}
      {state.pendingDelete && (
        <div className="mxb-toast">
          <span>Moved “{state.pendingDelete.path.replace(/\.md$/i, "")}” to Trash</span>
          <button type="button" className="mxb-toast__action" onClick={() => void store.undoDelete()}>Undo</button>
        </div>
      )}
      {state.notice && (
        <div className="mxb-toast" role="status">
          <span>{state.notice}</span>
          <button type="button" className="mxb-toast__action" onClick={() => store.dismissNotice()}>OK</button>
        </div>
      )}
      {state.actionError && (
        <div className="mxb-toast mxb-toast--error" role="alert">
          <span>{state.actionError}</span>
          <button type="button" className="mxb-toast__action" onClick={() => store.dismissError()}>Dismiss</button>
        </div>
      )}
    </div>
  );
}

export function BrainSurfaceView({ store, computerName, captureStorage }: { store: BrainStore; computerName: string; captureStorage?: CaptureQueueStorage }) {
  const state = useBrainState(store, (current) => current);
  const nowMs = useClock();
  const capture = useBrainCapture(store.client, state.connection, () => store.markChanged(), captureStorage);
  const [creating, setCreating] = useState(false);
  const name = state.status?.computerName || computerName;

  const newNote = () => {
    setCreating(true);
    const root = state.folders[""]?.entries ?? [];
    const hasInbox = root.some((entry) => entry.kind === "folder" && entry.path === NEW_NOTE_FOLDER);
    void store.createNote(hasInbox || state.status?.noteCount === 0 ? NEW_NOTE_FOLDER : "").finally(() => setCreating(false));
  };

  if (state.statusLoading || !state.available || (state.statusError && !state.status)) {
    return <BrainGate state={state} name={name} onRetry={() => void store.start()} />;
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
    const findShortcut = (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "f";
    if (findShortcut || (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey)) {
      event.preventDefault();
      store.showSearch();
    } else if (event.key === "Escape" && state.view === "search") {
      store.showNotes();
    }
  };
  return (
    <div className="mxb-root" onKeyDown={onKeyDown}>
      <header className="mxb-header">
        <span className="mxb-header__title">Brain</span>
        <span className="mxb-header__where">~/brain on {name}</span>
        <span className="mxb-note__spacer" />
        {capture.state.queued > 0 && <span className="mxb-header__where" role="status">{capture.state.queued} waiting to send</span>}
        <button type="button" className="mxb-button mxb-header__action" onClick={() => capture.setOpen(true)} title="Capture to Brain (⌘⇧C)">
          <NotebookPen size={14} aria-hidden="true" /> Capture <kbd className="mxb-nav__kbd">⌘⇧C</kbd>
        </button>
      </header>
      <div className="mxb-body">
        <BrainSidebar
          folders={state.folders} expanded={state.expanded} selectedPath={state.openPath}
          computerName={name} noteCount={state.status?.noteCount ?? null}
          connection={state.connection} lastSyncAt={state.lastSyncAt} nowMs={nowMs} creating={creating}
          index={state.index} view={state.view} onSearch={() => store.showSearch()}
          onToday={() => store.showDaily(localStamp().localDate)} onAsk={() => store.showAsk()}
          onNewNote={newNote}
          onToggleFolder={(path) => store.toggleFolder(path)}
          onOpenNote={(path) => void store.openNote(path)}
          onLoadMore={(dir) => void store.loadFolder(dir, true)}
          onRetry={(dir) => void store.loadFolder(dir)}
        />
        <main className="mxb-main">
          <BrainMainPane store={store} state={state} nowMs={nowMs} creating={creating} onNewNote={newNote} onCapture={() => capture.setOpen(true)} />
        </main>
      </div>
      {capture.open && (
        <CaptureOverlay client={store.client} onClose={() => capture.setOpen(false)}
          onSubmit={(input) => void capture.controller.submit(input)}
          onAsk={(question) => store.showAsk(question)} />
      )}
      <BrainToasts store={store} state={state}>
        <CaptureToastView controller={capture.controller} state={capture.state} />
      </BrainToasts>
    </div>
  );
}
