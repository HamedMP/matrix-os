import { useSyncExternalStore } from "react";
import {
  BRAIN_EVENT_HEARTBEAT_MS, BRAIN_UNDO_WINDOW_MS, brainErrorCopy,
  type BrainEvent, type BrainIndexState, type BrainNote, type BrainStatus, type BrainTreeEntry,
} from "@matrix-os/contracts/brain";
import { BrainConflictError, BrainRequestError, type BrainClient } from "./brain-client.js";

/** Coyote time: a blip never flashes red. */
export const BRAIN_RECONNECTING_AFTER_MS = 800;
export const BRAIN_OFFLINE_AFTER_MS = 5_000;
export const BRAIN_SAVE_DEBOUNCE_MS = 600;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const MAX_LOADED_FOLDERS = 2_000;
const INDEX_REFRESH_MS = 2_000;
const NOTICE_MS = 5_000;

export type BrainConnection = "connecting" | "live" | "reconnecting" | "offline";
export type BrainSaveState = "idle" | "saving" | "saved" | "error";

export interface BrainFolderState {
  entries: BrainTreeEntry[];
  nextCursor: string | null;
  loading: boolean;
  error: string | null;
}

export interface BrainOpenNote {
  path: string;
  etag: string;
  updatedAt: string;
}

export interface BrainPendingDelete {
  path: string;
  trashPath: string;
  entryId: string;
  undoUntil: string;
}

export interface BrainState {
  status: BrainStatus | null;
  statusLoading: boolean;
  statusError: string | null;
  /** False when the gateway answers that Brain is turned off. */
  available: boolean;
  folders: Readonly<Record<string, BrainFolderState>>;
  expanded: readonly string[];
  note: BrainOpenNote | null;
  openPath: string | null;
  noteLoading: boolean;
  noteError: string | null;
  draft: string;
  dirty: boolean;
  save: BrainSaveState;
  saveError: string | null;
  savedAt: string | null;
  /** A save lost a race. `current` is the server copy (null when it was deleted elsewhere). */
  conflict: { current: BrainNote | null } | null;
  pendingDelete: BrainPendingDelete | null;
  actionError: string | null;
  connection: BrainConnection;
  lastSyncAt: string | null;
  /** What the main pane shows. */
  view: "note" | "search";
  /** Bumps on every note change (stream events and our own saves); panes reload after it. */
  changeSeq: number;
  index: BrainIndexState | null;
  /** A short confirmation, e.g. after a rename. */
  notice: string | null;
}

const INITIAL_STATE: BrainState = {
  status: null, statusLoading: true, statusError: null, available: true,
  folders: {}, expanded: [],
  note: null, openPath: null, noteLoading: false, noteError: null,
  draft: "", dirty: false, save: "idle", saveError: null, savedAt: null,
  conflict: null, pendingDelete: null, actionError: null,
  connection: "connecting", lastSyncAt: null,
  view: "note", changeSeq: 0, index: null, notice: null,
};

function errorText(error: unknown): string {
  if (error instanceof BrainRequestError) return brainErrorCopy(error.code);
  return brainErrorCopy(undefined);
}

function parentFolder(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

export interface BrainStoreOptions {
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * The Brain surface state. Framework-free so Web and Electron share it; React reads it through
 * `useBrainState`. Edits stay local until the server confirms a save; a lost race keeps the draft.
 */
export class BrainStore {
  private state: BrainState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private saveTimer: unknown = null;
  private undoTimer: unknown = null;
  private livenessTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private indexTimer: unknown = null;
  private noticeTimer: unknown = null;
  private closeStream: (() => void) | null = null;
  private lastSeq: string | undefined;
  private lastAliveAt = 0;
  private streamDownAt: number | null = null;
  private reconnectDelay = RECONNECT_MIN_MS;
  private saving: Promise<void> | null = null;
  private noteRequest = 0;
  private disposed = false;

  constructor(readonly client: BrainClient, options: BrainStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  getState = (): BrainState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<BrainState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private setFolder(dir: string, patch: Partial<BrainFolderState>): void {
    const previous = this.state.folders[dir] ?? { entries: [], nextCursor: null, loading: false, error: null };
    let folders: Record<string, BrainFolderState> = { ...this.state.folders, [dir]: { ...previous, ...patch } };
    const keys = Object.keys(folders);
    if (keys.length > MAX_LOADED_FOLDERS) {
      // Collapsed folders reload on expand; keep the root and every expanded one.
      const keep = new Set(["", ...this.state.expanded, dir]);
      folders = Object.fromEntries(keys.filter((key) => keep.has(key)).map((key) => [key, folders[key]!]));
    }
    this.set({ folders });
  }

  async start(): Promise<void> {
    await this.refreshStatus();
    if (!this.state.available || this.disposed) return;
    await this.loadFolder("");
    void this.refreshIndex();
    this.connect();
  }

  async refreshIndex(): Promise<void> {
    try {
      this.set({ index: await this.client.index() });
    } catch (error: unknown) {
      // The footer simply omits index details; the vault still works.
      if (!(error instanceof BrainRequestError)) console.warn("[brain] index state failed:", error instanceof Error ? error.name : typeof error);
    }
  }

  private scheduleIndexRefresh(): void {
    if (this.indexTimer !== null || this.disposed) return;
    this.indexTimer = this.setTimer(() => {
      this.indexTimer = null;
      void this.refreshIndex();
    }, INDEX_REFRESH_MS);
  }

  private noteChanged(): void {
    this.set({ changeSeq: this.state.changeSeq + 1 });
    this.scheduleIndexRefresh();
  }

  showSearch(): void {
    if (this.state.view !== "search") this.set({ view: "search" });
  }

  showNotes(): void {
    if (this.state.view !== "note") this.set({ view: "note" });
  }

  private showNotice(text: string): void {
    if (this.noticeTimer !== null) this.clearTimer(this.noticeTimer);
    this.set({ notice: text });
    this.noticeTimer = this.setTimer(() => {
      this.noticeTimer = null;
      this.set({ notice: null });
    }, NOTICE_MS);
  }

  dismissNotice(): void {
    if (this.noticeTimer !== null) { this.clearTimer(this.noticeTimer); this.noticeTimer = null; }
    this.set({ notice: null });
  }

  /** Renames the open note in its folder. Unsaved edits are saved first; inbound links are rewritten by the gateway. */
  async renameNote(name: string): Promise<void> {
    const clean = name.trim().replace(/\.md$/i, "");
    const note = this.state.note;
    if (!note || !clean || clean.includes("/") || clean.startsWith(".")) {
      if (note && clean !== "") this.set({ actionError: brainErrorCopy("invalid") });
      return;
    }
    const folder = parentFolder(note.path);
    const to = folder ? `${folder}/${clean}.md` : `${clean}.md`;
    if (to === note.path) return;
    this.set({ actionError: null });
    await this.flush();
    const current = this.state.note;
    if (!current || this.state.conflict || this.state.dirty) return;
    try {
      const result = await this.client.vault.move({ from: current.path, to, baseEtag: current.etag });
      await this.refreshAfterChange(result.from);
      await this.refreshAfterChange(result.to);
      await this.openNote(result.to);
      const links = `${result.rewrittenLinks} ${result.rewrittenLinks === 1 ? "link" : "links"} updated in ${result.rewrittenNotes} ${result.rewrittenNotes === 1 ? "note" : "notes"}`;
      const skipped = result.skippedNotes.length > 0 ? ` · not changed: ${result.skippedNotes.map((path) => path.replace(/\.md$/i, "")).join(", ")}` : "";
      this.showNotice(`Renamed · ${links}${skipped}`);
      this.noteChanged();
    } catch (error: unknown) {
      this.set({ actionError: errorText(error) });
    }
  }

  async refreshStatus(): Promise<void> {
    try {
      const status = await this.client.status();
      this.set({ status, statusLoading: false, statusError: null, available: status.enabled });
    } catch (error: unknown) {
      const off = error instanceof BrainRequestError && error.code === "unavailable";
      this.set({ statusLoading: false, statusError: off ? null : errorText(error), available: !off });
    }
  }

  async loadFolder(dir: string, more = false): Promise<void> {
    const current = this.state.folders[dir];
    if (current?.loading) return;
    const cursor = more ? current?.nextCursor ?? undefined : undefined;
    if (more && !cursor) return;
    this.setFolder(dir, { loading: true, error: null });
    try {
      const page = await this.client.vault.tree(dir, cursor);
      const entries = more ? [...(this.state.folders[dir]?.entries ?? []), ...page.entries] : page.entries;
      this.setFolder(dir, { entries, nextCursor: page.nextCursor, loading: false });
      this.set({ lastSyncAt: new Date(this.now()).toISOString() });
    } catch (error: unknown) {
      this.setFolder(dir, { loading: false, error: errorText(error) });
    }
  }

  toggleFolder(dir: string): void {
    const open = this.state.expanded.includes(dir);
    this.set({ expanded: open ? this.state.expanded.filter((path) => path !== dir) : [...this.state.expanded, dir] });
    if (!open && !this.state.folders[dir]) void this.loadFolder(dir);
  }

  async openNote(path: string): Promise<void> {
    if (this.state.view !== "note") this.set({ view: "note" });
    if (this.state.openPath === path && this.state.note) return;
    await this.flush();
    const request = ++this.noteRequest;
    this.set({ openPath: path, noteLoading: true, noteError: null, conflict: null, saveError: null, save: "idle" });
    try {
      const note = await this.client.vault.read(path);
      if (request !== this.noteRequest) return;
      this.set({
        note: { path: note.path, etag: note.etag, updatedAt: note.updatedAt },
        draft: note.content, dirty: false, noteLoading: false,
      });
    } catch (error: unknown) {
      if (request !== this.noteRequest) return;
      this.set({ note: null, draft: "", dirty: false, noteLoading: false, noteError: errorText(error) });
    }
  }

  setDraft(text: string): void {
    if (!this.state.note || text === this.state.draft) return;
    this.set({ draft: text, dirty: true, save: this.state.save === "error" ? "error" : this.state.save });
    if (this.state.conflict) return; // The user resolves the conflict first.
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) this.clearTimer(this.saveTimer);
    this.saveTimer = this.setTimer(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, BRAIN_SAVE_DEBOUNCE_MS);
  }

  /** Saves now if there are unsaved edits. Resolves once the server answered. */
  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      this.clearTimer(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.saving) await this.saving;
    if (this.state.dirty && !this.state.conflict) await this.saveNow();
  }

  saveNow(baseEtagOverride?: string | null): Promise<void> {
    if (this.saving) return this.saving.then(() => (this.state.dirty ? this.saveNow(baseEtagOverride) : undefined));
    const note = this.state.note;
    if (!note) return Promise.resolve();
    const content = this.state.draft;
    const baseEtag = baseEtagOverride === undefined ? note.etag : baseEtagOverride;
    this.set({ save: "saving", saveError: null });
    this.saving = (async () => {
      try {
        const result = await this.client.vault.write({ path: note.path, content, baseEtag });
        if (this.state.note?.path !== note.path) return;
        const stillDirty = this.state.draft !== content;
        this.set({
          note: { path: result.path, etag: result.etag, updatedAt: result.updatedAt },
          dirty: stillDirty, save: "saved", savedAt: result.updatedAt, conflict: null,
          lastSyncAt: new Date(this.now()).toISOString(),
        });
        if (result.created) void this.refreshAfterChange(result.path);
        this.noteChanged();
        if (stillDirty) this.scheduleSave();
      } catch (error: unknown) {
        if (error instanceof BrainConflictError) {
          this.set({ conflict: { current: error.current }, save: "idle" });
          return;
        }
        this.set({ save: "error", saveError: errorText(error) });
      }
    })().finally(() => { this.saving = null; });
    return this.saving;
  }

  /** Keep the local text: save it over the server copy the conflict reported. */
  async keepMine(): Promise<void> {
    const conflict = this.state.conflict;
    if (!conflict) return;
    this.set({ conflict: null });
    await this.saveNow(conflict.current?.etag ?? null);
  }

  /** Drop the local text and take the server copy. */
  useTheirs(): void {
    const conflict = this.state.conflict;
    if (!conflict) return;
    if (!conflict.current) {
      this.set({ conflict: null, note: null, openPath: null, draft: "", dirty: false, save: "idle" });
      return;
    }
    const current = conflict.current;
    this.set({
      conflict: null, draft: current.content, dirty: false, save: "idle",
      note: { path: current.path, etag: current.etag, updatedAt: current.updatedAt },
    });
  }

  /** Creates a note that must not exist yet, then opens it. Picks a free name for `Untitled`. */
  async createNote(folder: string, title = "Untitled"): Promise<void> {
    this.set({ actionError: null });
    const existing = new Set((this.state.folders[folder]?.entries ?? []).map((entry) => entry.name.toLowerCase()));
    let name = `${title}.md`;
    for (let n = 2; existing.has(name.toLowerCase()) && n < 1000; n++) name = `${title} ${n}.md`;
    const path = folder ? `${folder}/${name}` : name;
    try {
      await this.flush();
      const result = await this.client.vault.write({ path, content: `# ${title}\n\n`, baseEtag: null });
      if (folder && !this.state.expanded.includes(folder)) this.set({ expanded: [...this.state.expanded, folder] });
      await this.refreshAfterChange(result.path);
      await this.openNote(result.path);
    } catch (error: unknown) {
      this.set({ actionError: error instanceof BrainConflictError ? brainErrorCopy("conflict") : errorText(error) });
    }
  }

  async deleteNote(path: string): Promise<void> {
    this.set({ actionError: null });
    this.finishPendingDelete();
    if (this.state.openPath === path) {
      if (this.saveTimer !== null) { this.clearTimer(this.saveTimer); this.saveTimer = null; }
      if (this.saving) await this.saving;
    }
    try {
      const result = await this.client.vault.remove(path);
      // The note left the vault only now that the server confirmed it.
      if (this.state.openPath === path) this.set({ note: null, openPath: null, draft: "", dirty: false, save: "idle", conflict: null });
      this.set({ pendingDelete: { path, trashPath: result.trashPath, entryId: result.entryId, undoUntil: result.undoUntil } });
      this.undoTimer = this.setTimer(() => this.finishPendingDelete(), BRAIN_UNDO_WINDOW_MS);
      await this.refreshAfterChange(path);
    } catch (error: unknown) {
      this.set({ actionError: errorText(error) });
    }
  }

  async undoDelete(): Promise<void> {
    const pending = this.state.pendingDelete;
    if (!pending) return;
    this.finishPendingDelete();
    try {
      const restored = await this.client.vault.restore({ trashPath: pending.trashPath, entryId: pending.entryId });
      await this.refreshAfterChange(restored.path);
      await this.openNote(restored.path);
    } catch (error: unknown) {
      this.set({ actionError: errorText(error) });
    }
  }

  private finishPendingDelete(): void {
    if (this.undoTimer !== null) { this.clearTimer(this.undoTimer); this.undoTimer = null; }
    if (this.state.pendingDelete) this.set({ pendingDelete: null });
  }

  dismissError(): void {
    this.set({ actionError: null });
  }

  private async refreshAfterChange(path: string): Promise<void> {
    const dirs = new Set([parentFolder(path)]);
    let dir = parentFolder(path);
    while (dir) { dir = parentFolder(dir); dirs.add(dir); }
    await Promise.all([...dirs].filter((key) => key === "" || this.state.folders[key]).map((key) => this.loadFolder(key)));
    await this.refreshStatus();
  }

  private handleEvent(event: BrainEvent): void {
    this.lastSeq = event.seq;
    this.markAlive();
    const { path, change, etag } = event.payload;
    this.noteChanged();
    if (change !== "updated") void this.refreshAfterChange(path);
    if (this.state.openPath !== path || !this.state.note) return;
    if (etag === this.state.note.etag) return; // Our own save.
    if (change === "deleted") {
      if (!this.state.dirty) this.set({ note: null, openPath: null, draft: "", save: "idle" });
      return;
    }
    // A clean note follows the server; a dirty one keeps its text and the next save reports the conflict.
    if (!this.state.dirty) {
      void this.reloadOpenNote(path);
    }
  }

  private async reloadOpenNote(path: string): Promise<void> {
    const request = ++this.noteRequest;
    try {
      const note = await this.client.vault.read(path);
      if (request !== this.noteRequest || this.state.openPath !== path || this.state.dirty) return;
      this.set({ note: { path: note.path, etag: note.etag, updatedAt: note.updatedAt }, draft: note.content });
    } catch (error: unknown) {
      if (request === this.noteRequest) this.set({ noteError: errorText(error) });
    }
  }

  private markAlive(): void {
    this.lastAliveAt = this.now();
    this.streamDownAt = null;
    this.reconnectDelay = RECONNECT_MIN_MS;
    if (this.state.connection !== "live") this.set({ connection: "live", lastSyncAt: new Date(this.lastAliveAt).toISOString() });
  }

  /** Re-evaluates the coyote-time connection state. Exposed for tests. */
  tickLiveness(): void {
    if (this.disposed) return;
    const now = this.now();
    let silentFor: number;
    if (this.streamDownAt !== null) silentFor = now - this.streamDownAt;
    else if (this.lastAliveAt > 0) silentFor = now - this.lastAliveAt - BRAIN_EVENT_HEARTBEAT_MS;
    else return;
    const next: BrainConnection = silentFor >= BRAIN_OFFLINE_AFTER_MS ? "offline"
      : silentFor >= BRAIN_RECONNECTING_AFTER_MS ? "reconnecting" : this.state.connection;
    if (next !== this.state.connection) this.set({ connection: next });
  }

  private connect(): void {
    if (this.disposed) return;
    this.closeStream?.();
    this.lastAliveAt = this.now();
    this.closeStream = this.client.events.subscribe(this.lastSeq, {
      onEvent: (event) => this.handleEvent(event),
      onOpen: () => this.markAlive(),
      onHeartbeat: () => this.markAlive(),
      onResyncRequired: () => {
        this.lastSeq = undefined;
        void this.loadFolder("");
        if (this.state.openPath && !this.state.dirty) void this.reloadOpenNote(this.state.openPath);
      },
      onError: () => this.streamDown(),
    });
    if (this.livenessTimer === null) this.scheduleLiveness();
  }

  private scheduleLiveness(): void {
    this.livenessTimer = this.setTimer(() => {
      this.tickLiveness();
      if (!this.disposed) this.scheduleLiveness();
    }, 250);
  }

  private streamDown(): void {
    if (this.disposed) return;
    this.closeStream = null;
    const firstFailure = this.streamDownAt === null;
    if (firstFailure) {
      this.streamDownAt = this.now();
      // Exact coyote deadlines; the periodic tick only covers a silent (heartbeat-less) stream.
      this.setTimer(() => this.tickLiveness(), BRAIN_RECONNECTING_AFTER_MS);
      this.setTimer(() => this.tickLiveness(), BRAIN_OFFLINE_AFTER_MS);
    }
    // A routine stream rotation reconnects at once, inside the 800 ms grace; repeated failures back off.
    const delay = firstFailure ? 0 : this.reconnectDelay;
    if (!firstFailure) this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    if (this.reconnectTimer !== null) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of [this.saveTimer, this.undoTimer, this.livenessTimer, this.reconnectTimer, this.indexTimer, this.noticeTimer]) {
      if (timer !== null) this.clearTimer(timer);
    }
    this.saveTimer = this.undoTimer = this.livenessTimer = this.reconnectTimer = this.indexTimer = this.noticeTimer = null;
    this.closeStream?.();
    this.closeStream = null;
    this.listeners.clear();
  }
}

export function useBrainState<T>(store: BrainStore, select: (state: BrainState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()), () => select(store.getState()));
}
