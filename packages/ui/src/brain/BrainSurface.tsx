import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { useRegistry } from "../studio/registry/create-registry.js";
import { studioCommands } from "../studio/registry/registries.js";
import { FileText, NotebookPen } from "lucide-react";
import { BRAIN_VAULT_FOLDERS } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";
import { BrainStore, useBrainState, type BrainPendingDraft, type BrainState } from "./brain-store.js";
import { BrainSidebar } from "./BrainSidebar.js";
import { useBrainStudioSidebar } from "./BrainStudioSidebar.js";
import { EmptyVault } from "./EmptyVault.js";
import { NoteEditor } from "./NoteEditor.js";
import { BacklinksPane } from "./BacklinksPane.js";
import { SearchView } from "./SearchView.js";
import { AskView } from "./AskView.js";
import { DailyNote } from "./DailyNote.js";
import { CaptureOverlay } from "./CaptureOverlay.js";
import { BRAIN_CAPTURE_SHORTCUT } from "./capture-request.js";
import { localStamp, type BrainCaptureController, type CaptureControllerState } from "./capture-controller.js";
import type { CaptureQueueStorage } from "./capture-queue.js";
import { useBrainCapture } from "./use-brain-capture.js";
import { useDelayedFlag } from "./use-delayed-flag.js";
import { GraphView } from "./graph/index.js";
import { PrivacyView } from "./PrivacyView.js";
import { PausedBanner, PauseButton } from "./PauseControl.js";
import { useBrainPause } from "./brain-pause.js";
import { HerOnboarding } from "../brain-onboarding/HerOnboarding.js";
import { useHerAvailable } from "./use-her-available.js";
import { newNoteName, useWikiLinks } from "./use-wiki-links.js";
import "./brain.css";

export interface BrainSurfaceProps {
  /** A new client (new account or computer) starts a fresh store. */
  client: BrainClient;
  /** The computer this vault lives on, e.g. "Main computer". */
  computerName: string;
  /** Where unsent captures wait; IndexedDB by default. */
  captureStorage?: CaptureQueueStorage;
  /** Retains an unsaved edit while the Studio vault binding is unavailable. */
  draftRecovery?: { load(): BrainPendingDraft | undefined; save(draft: BrainPendingDraft | undefined): void };
  /** Opens an app that holds a search result (host-specific: a window on Web, a tab on Electron). */
  onOpenApp?: (slug: string, title: string) => void;
  /** Opens the capture overlay once whenever this key changes to a new non-null value (Studio `brain.capture`). */
  openCaptureKey?: string | null;
  /** Provided by the Studio tab host. Only its active tab supplies the rail pane. */
  studioActive?: boolean;
  /** The host has enabled the Chat Memory surface. */
  memoryAvailable?: boolean;
}

const NEW_NOTE_FOLDER: string = BRAIN_VAULT_FOLDERS.includes("Inbox") ? "Inbox" : "";

/** Brain · ~/brain: the vault tree, the note editor and their states. Shared by Web and Electron. */
export function BrainSurface({ client, draftRecovery, ...view }: BrainSurfaceProps) {
  const [store, setStore] = useState<BrainStore | null>(null);
  useEffect(() => {
    const pendingDraft = draftRecovery?.load();
    if (pendingDraft) draftRecovery?.save(undefined);
    const next = new BrainStore(client, { pendingDraft });
    setStore(next);
    void next.start();
    return () => {
      const { dirty, note, draft, conflict, save } = next.getState();
      const pending = dirty && note ? { note, draft, conflict } : undefined;
      if (pending) draftRecovery?.save(pending);
      if (pendingDraft && pending && save === "error" && pending.draft === pendingDraft.draft) {
        // A remount must leave recovered text for the owner's Retry save action.
        next.dispose();
        return;
      }
      void next.flush().finally(() => {
        next.dispose();
        if (pending && !next.getState().dirty && draftRecovery?.load() === pending) draftRecovery?.save(undefined);
      });
    };
  }, [client, draftRecovery]);
  if (!store) return <div className={rootClass(view.studioActive)} aria-busy="true" />;
  return <BrainSurfaceView store={store} {...view} />;
}

// Brain views can expose private owner content, including note titles in Graph.
const rootClass = (studioActive: boolean | undefined) =>
  studioActive === undefined ? "mxb-root ph-no-capture" : "mxb-root mxb-root--studio ph-no-capture";

function useClock(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function Notice({ title, body, alert, icon, children }: { title: string; body: string; alert?: boolean; icon?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mxb-empty" role={alert ? "alert" : undefined}>
      {icon && <div className="mxb-empty__icon" aria-hidden="true">{icon}</div>}
      <h2 className="mxb-empty__title">{title}</h2>
      <p className="mxb-empty__body">{body}</p>
      {children && <div className="mxb-empty__actions">{children}</div>}
    </div>
  );
}

/** Loading, turned-off and failed states before the vault can show. Null once Brain is ready. */
function BrainGate({ state, name, className, onRetry }: { state: BrainState; name: string; className: string; onRetry(): void }) {
  const showSkeleton = useDelayedFlag(state.statusLoading);
  if (state.statusLoading) return <div className={className} aria-busy="true">{showSkeleton && <div className="mxb-skeleton" />}</div>;
  if (!state.available) {
    return <div className={className}><Notice title="Brain isn't turned on" body={`Brain isn't available on ${name} yet.`} /></div>;
  }
  return (
    <div className={className}>
      <Notice title="Brain couldn't load" body={state.statusError ?? ""} alert>
        <button type="button" className="mxb-button" onClick={onRetry}>Try again</button>
      </Notice>
    </div>
  );
}

function EditorFor({ store, state, nowMs }: { store: BrainStore; state: BrainState; nowMs: number }) {
  const note = state.note;
  const links = useWikiLinks(store.client, state.draft, state.changeSeq);
  if (!note) return null;
  // A known note opens; a link search says is missing becomes a new Inbox note; unknown opens Search.
  const openLink = (target: string) => {
    const path = links.pathFor(target);
    if (path) { void store.openNote(path); return; }
    const name = newNoteName(target);
    if (path === null && name) void store.createNote("Inbox", name);
    else store.showSearch();
  };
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
      onOpenLink={openLink} linkStatus={links.status}
    />
  );
}

// Stable per store, so the graph and privacy views don't refetch on every render.
const graphLoaders = new WeakMap<BrainStore, Parameters<typeof GraphView>[0]["loadGraph"]>();
function loadGraph(store: BrainStore) {
  let loader = graphLoaders.get(store);
  if (!loader) { loader = (query, signal) => store.client.graph(query, signal); graphLoaders.set(store, loader); }
  return loader;
}
const factLoaders = new WeakMap<BrainStore, () => ReturnType<BrainStore["client"]["privacy"]>>();
function loadFacts(store: BrainStore) {
  let loader = factLoaders.get(store);
  if (!loader) { loader = () => store.client.privacy(); factLoaders.set(store, loader); }
  return loader;
}

interface MainPaneProps {
  onMeet?: () => void;
  onOpenApp?: (slug: string, title: string) => void;
  store: BrainStore;
  state: BrainState;
  nowMs: number;
  creating: boolean;
  onNewNote(): void;
  onCapture(): void;
  toolbarActions?: ReactNode;
}

/** Graph, privacy, search and Ask: views that don't depend on the open note's editor state. */
function SecondaryView({ store, state, nowMs, onOpenApp, toolbarActions }: Pick<MainPaneProps, "store" | "state" | "nowMs" | "onOpenApp" | "toolbarActions">) {
  const open = (path: string) => void store.openNote(path);
  switch (state.view) {
    case "graph": return <GraphView loadGraph={loadGraph(store)} currentPath={state.openPath} onOpenNote={open} toolbarActions={toolbarActions} />;
    case "privacy": return <PrivacyView loadFacts={loadFacts(store)} />;
    case "search": return <SearchView client={store.client} nowMs={nowMs} onOpenNote={open} onOpenApp={onOpenApp} onAsk={(question) => store.showAsk(question)} />;
    case "ask":
      return (
        <AskView key={state.ask?.nonce ?? 0} client={store.client} nowMs={nowMs} initialQuestion={state.ask?.question}
          scope={state.ask?.scope} onOpenNote={open} onOpenApp={onOpenApp} onSearch={() => store.showSearch()} />
      );
    default: return null;
  }
}

function BrainMainPane({ store, state, nowMs, creating, onNewNote, onCapture, onMeet, onOpenApp, toolbarActions }: MainPaneProps) {
  const showSkeleton = useDelayedFlag(state.noteLoading);
  if (state.view !== "note" && state.view !== "daily") return <SecondaryView store={store} state={state} nowMs={nowMs} onOpenApp={onOpenApp} toolbarActions={toolbarActions} />;
  if (state.view === "daily" && state.dailyDate) {
    const date = state.dailyDate;
    const editor = state.openPath === `Daily/${date}.md` ? <EditorFor store={store} state={state} nowMs={nowMs} /> : null;
    return (
      <DailyNote client={store.client} date={date} today={localStamp().localDate} changeSeq={state.changeSeq} editor={editor}
        onOpened={(path) => void store.openNote(path, "daily")} onOpenNote={(path) => void store.openNote(path)}
        onChangeDate={(next) => store.showDaily(next)} onCapture={onCapture} />
    );
  }
  if (state.status?.noteCount === 0 && !state.openPath) return <EmptyVault busy={creating} onStartWriting={onNewNote} onMeet={onMeet} />;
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
    <Notice title="Pick a note" body="Or start a new one." icon={<FileText size={18} />}>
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

export function BrainSurfaceView({ store, computerName, captureStorage, openCaptureKey, onOpenApp, studioActive, memoryAvailable }: Omit<BrainSurfaceProps, "client"> & { store: BrainStore }) {
  const state = useBrainState(store, (current) => current);
  const pause = useBrainPause(store.pause);
  const nowMs = useClock();
  const capture = useBrainCapture(store.client, state.connection, () => store.markChanged(), captureStorage);
  const [creating, setCreating] = useState(false);
  const [meeting, setMeeting] = useState(false);
  const her = useHerAvailable(store.client);
  const onMeet = her.available ? () => setMeeting(true) : undefined;
  const name = state.status?.computerName || computerName;
  const className = rootClass(studioActive);
  const sidebarTarget = useBrainStudioSidebar(studioActive === true);
  const commands = useRegistry(studioCommands);
  const openMemory = memoryAvailable ? commands.find((command) => command.id === "memory.open")?.run : undefined;
  const captureShortcut = formatShortcut(BRAIN_CAPTURE_SHORTCUT);
  const { setOpen: setCaptureOpen } = capture;
  useEffect(() => {
    if (openCaptureKey) setCaptureOpen(true);
  }, [openCaptureKey, setCaptureOpen]);

  const newNote = () => {
    setCreating(true);
    const root = state.folders[""]?.entries ?? [];
    const hasInbox = root.some((entry) => entry.kind === "folder" && entry.path === NEW_NOTE_FOLDER);
    void store.createNote(hasInbox || state.status?.noteCount === 0 ? NEW_NOTE_FOLDER : "").finally(() => setCreating(false));
  };

  if (state.statusLoading || !state.available || (state.statusError && !state.status)) {
    return <BrainGate state={state} name={name} className={className} onRetry={() => void store.start()} />;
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
  const sidebar = (
    <BrainSidebar
      folders={state.folders} expanded={state.expanded} selectedPath={state.openPath}
      computerName={name} noteCount={state.status?.noteCount ?? null}
      connection={state.connection} lastSyncAt={state.lastSyncAt} nowMs={nowMs} creating={creating}
      index={state.index} view={state.view} onSearch={() => store.showSearch()}
      onToday={() => store.showDaily(localStamp().localDate)} onAsk={() => store.showAsk()}
      onGraph={() => store.showView("graph")} onPrivacy={() => store.showView("privacy")} onMemory={openMemory}
      meet={onMeet ? { label: her.resumable ? "Continue meeting your brain" : "Meet your brain", onOpen: onMeet } : undefined}
      onNewNote={newNote}
      onToggleFolder={(path) => store.toggleFolder(path)}
      onOpenNote={(path) => void store.openNote(path)}
      onLoadMore={(dir) => void store.loadFolder(dir, true)}
      onRetry={(dir) => void store.loadFolder(dir)}
    />
  );
  const showActionsInView = sidebarTarget !== null && state.view === "graph";
  const brainActions = (
    <>
      {capture.state.queued > 0 && <span className="mxb-header__where" role="status">{capture.state.queued} waiting to send</span>}
      <PauseButton state={pause} onToggle={() => void store.pause.toggle()} />
      <button type="button" className="mxb-button mxb-header__action" onClick={() => capture.setOpen(true)} title={`Capture to Brain (${captureShortcut})`}>
        <NotebookPen size={14} aria-hidden="true" /> Capture <kbd className="mxb-nav__kbd">{captureShortcut}</kbd>
      </button>
    </>
  );
  return (
    <div className={className} onKeyDown={onKeyDown}>
      {!showActionsInView && (
        <header className="mxb-header">
          {!sidebarTarget && <>
            <span className="mxb-header__title">Brain</span>
            <span className="mxb-header__where">~/brain on {name}</span>
          </>}
          <span className="mxb-note__spacer" />
          {brainActions}
        </header>
      )}
      <PausedBanner state={pause} onResume={() => void store.pause.toggle()} onDismissError={() => store.pause.dismissError()} />
      <div className="mxb-body">
        {sidebarTarget ? createPortal(sidebar, sidebarTarget) : sidebar}
        <main className="mxb-main">
          <BrainMainPane store={store} state={state} nowMs={nowMs} creating={creating} onNewNote={newNote}
            onCapture={() => capture.setOpen(true)} onMeet={onMeet} onOpenApp={onOpenApp} toolbarActions={showActionsInView ? brainActions : undefined} />
        </main>
      </div>
      {capture.open && (
        <CaptureOverlay client={store.client} onClose={() => capture.setOpen(false)}
          onSubmit={(input) => void capture.controller.submit(input)}
          onAsk={(question) => store.showAsk(question)} />
      )}
      {meeting && store.client.onboarding && (
        <HerOnboarding client={store.client.onboarding}
          onClose={() => { setMeeting(false); store.markChanged(); void store.refreshStatus().then(() => store.loadFolder("")); }}
          onAsk={() => { setMeeting(false); store.showAsk(); }} />
      )}
      <BrainToasts store={store} state={state}>
        <CaptureToastView controller={capture.controller} state={capture.state} />
      </BrainToasts>
    </div>
  );
}
