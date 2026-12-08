import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { BRAIN_VAULT_FOLDERS } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";
import { BrainStore, useBrainState, type BrainState } from "./brain-store.js";
import { BrainSidebar } from "./BrainSidebar.js";
import { EmptyVault } from "./EmptyVault.js";
import { NoteEditor } from "./NoteEditor.js";
import { BacklinksPane } from "./BacklinksPane.js";
import { SearchView } from "./SearchView.js";
import { useDelayedFlag } from "./use-delayed-flag.js";
import "./brain.css";

export interface BrainSurfaceProps {
  /** A new client (new account or computer) starts a fresh store. */
  client: BrainClient;
  /** The computer this vault lives on, e.g. "Main computer". */
  computerName: string;
}

const NEW_NOTE_FOLDER: string = BRAIN_VAULT_FOLDERS.includes("Inbox") ? "Inbox" : "";

/** Brain · ~/brain: the vault tree, the note editor and their states. Shared by Web and Electron. */
export function BrainSurface({ client, computerName }: BrainSurfaceProps) {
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
  return <BrainSurfaceView store={store} computerName={computerName} />;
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

function BrainMainPane({ store, state, nowMs, creating, onNewNote }: {
  store: BrainStore; state: BrainState; nowMs: number; creating: boolean; onNewNote(): void;
}) {
  const showSkeleton = useDelayedFlag(state.noteLoading);
  if (state.view === "search") {
    return <SearchView client={store.client} nowMs={nowMs} onOpenNote={(path) => void store.openNote(path)} />;
  }
  if (state.status?.noteCount === 0 && !state.openPath) return <EmptyVault busy={creating} onStartWriting={onNewNote} />;
  const note = state.note;
  if (note && state.openPath) {
    return (
      <div className="mxb-main__split">
        <NoteEditor
          path={note.path} draft={state.draft} updatedAt={state.savedAt ?? note.updatedAt}
          save={state.save} saveError={state.saveError} conflict={state.conflict} nowMs={nowMs}
          onChange={(text) => store.setDraft(text)}
          onSaveNow={() => void store.flush()}
          onKeepMine={() => void store.keepMine()}
          onUseTheirs={() => store.useTheirs()}
          onDelete={() => void store.deleteNote(note.path)}
          onRename={(name) => void store.renameNote(name)}
        />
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

function BrainToasts({ store, state }: { store: BrainStore; state: BrainState }) {
  return (
    <div className="mxb-toasts" aria-live="polite">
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

export function BrainSurfaceView({ store, computerName }: { store: BrainStore; computerName: string }) {
  const state = useBrainState(store, (current) => current);
  const nowMs = useClock();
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
      </header>
      <div className="mxb-body">
        <BrainSidebar
          folders={state.folders} expanded={state.expanded} selectedPath={state.openPath}
          computerName={name} noteCount={state.status?.noteCount ?? null}
          connection={state.connection} lastSyncAt={state.lastSyncAt} nowMs={nowMs} creating={creating}
          index={state.index} searchActive={state.view === "search"} onSearch={() => store.showSearch()}
          onNewNote={newNote}
          onToggleFolder={(path) => store.toggleFolder(path)}
          onOpenNote={(path) => void store.openNote(path)}
          onLoadMore={(dir) => void store.loadFolder(dir, true)}
          onRetry={(dir) => void store.loadFolder(dir)}
        />
        <main className="mxb-main">
          <BrainMainPane store={store} state={state} nowMs={nowMs} creating={creating} onNewNote={newNote} />
        </main>
      </div>
      <BrainToasts store={store} state={state} />
    </div>
  );
}
