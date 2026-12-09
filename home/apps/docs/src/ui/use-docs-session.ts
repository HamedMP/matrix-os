/**
 * The app's one `DocumentSession`, its recent-documents store, and the
 * actions that replace the active document (open, open from the computer,
 * new, close) with the "unsaved changes" question (Save, Discard, Cancel)
 * when the session refuses to leave the current one, or before closing.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { MatrixOSBridge } from "../../../_shared/matrix-os";
import { createDocxFromMarkdown, openDocx } from "../../../_shared/office-engine/docx/index";
import { isOfficeError } from "../../../_shared/office-engine/index";
import { type OpenPathResult, useToast, watchLeave } from "../../../_shared/office-ui";
import { DocumentSession, type LocalFileInput, type OpenResult, type RecentFile, type RecentMirrorKind, RecentFilesStore } from "../session/index";
import { isDocxPath } from "./file-picker-model";
import { useDocumentBound } from "./document-bound";
import { saveForLeave } from "./leave-flow";
import { DOCS_TEMPLATES, type DocsTemplateId, templateMarkdown } from "./templates";

/** Longest Markdown accepted for a new document. */
export const MAX_MARKDOWN_LENGTH = 1_000_000;

export interface SessionHandles {
  session: DocumentSession;
  recents: RecentFilesStore | null;
}

export function useDocsSession(bridge: MatrixOSBridge | undefined, author: string, autosave: boolean): SessionHandles | null {
  const [handles, setHandles] = useState<SessionHandles | null>(null);
  useEffect(() => {
    const files = bridge?.files;
    if (files === undefined) return undefined;
    const officeHome = bridge?.officeHome;
    const recents = bridge?.db === undefined ? null : new RecentFilesStore({
      db: bridge.db,
      ...(officeHome ? {
        mirror: (path: string, kind: RecentMirrorKind, editedAt?: string) =>
          officeHome.touch({
            path,
            intent: kind === "saved" ? "save" : "open",
            ...(kind === "saved-as" ? { edited: true } : {}),
            ...(editedAt === undefined ? {} : { editedAt }),
          }),
      } : {}),
    });
    const session = new DocumentSession({ files, author, recents, autosave });
    setHandles({ session, recents });
    // The shell may remove the window at any moment: save as soon as it loses focus or is hidden.
    const stopLeave =
      typeof window === "undefined"
        ? () => undefined
        : watchLeave(window, {
            flush: () => {
              const state = session.getState();
              if (state.dirty && state.path !== null) void session.flush();
            },
            dirty: () => session.getState().dirty,
            log: (message, error) => console.warn(`[docs] ${message}`, error instanceof Error ? error.name : error),
          });
    return () => {
      stopLeave();
      // Unsaved work of a closing app is saved when possible; the session is then dropped.
      void session.flush().finally(() => session.dispose());
    };
  }, [bridge, author, autosave]);
  return handles;
}

export interface RecentDocuments {
  items: RecentFile[];
  /** True until the first read finished. */
  loading: boolean;
  /** Forgets a document, then reads the list again. */
  remove(path: string): Promise<void>;
}

/** The recent documents, read again whenever another document becomes active. */
export function useRecentDocuments(recents: RecentFilesStore | null, documentKey: number): RecentDocuments {
  const [items, setItems] = useState<RecentFile[]>([]);
  const [loading, setLoading] = useState(recents !== null);
  useEffect(() => {
    if (recents === null) return undefined;
    let live = true;
    // The store logs and swallows its own failures and resolves an empty list.
    void recents.list().then((entries) => {
      if (!live) return;
      setItems(entries);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [recents, documentKey]);
  const remove = useCallback(
    async (path: string) => {
      if (recents === null) return;
      // The list shows what the store holds after the delete, so a failed delete keeps the entry.
      try {
        await recents.remove(path);
        setItems(await recents.list());
      } catch (error) {
        console.warn("[docs] forgetting a recent document failed", error instanceof Error ? error.name : error);
      }
    },
    [recents],
  );
  return { items, loading, remove };
}

/** Shown in the unsaved-changes question when Save threw instead of answering. */
export const SAVE_FAILED_MESSAGE = "The document could not be saved. Try again, or discard your changes.";

export type BlockedReason = "unsaved_changes" | "conflict" | "save_failed";

/** The question asked before the current document is left with unsaved changes. */
export interface PendingLeave {
  reason: BlockedReason;
  /** Name of the document being left. */
  name: string;
  /** True for a document from the computer: Save downloads it. */
  local: boolean;
  /** A save is running. */
  busy: boolean;
  /** Why the last Save failed, safe to show. */
  error: string | null;
}

export interface DocumentActions {
  openPath(path: string): Promise<void>;
  /** Opens a file from the computer as a local document. */
  openLocalFile(file: LocalFileInput): Promise<void>;
  /** Marks a new move that is not run yet (an import still saving its copy); the function stays true until another move starts. */
  claim(): () => boolean;
  /** Opens a saved copy without counting as a new move; a failed read is left unreported for the caller's fallback. */
  openCopy(path: string): Promise<OpenPathResult>;
  /**
   * Starts a blank document. `onOpened` runs only when this create opened, right
   * after it became the active document (also after Discard in the unsaved-changes
   * question); a blocked, cancelled or superseded create never calls it.
   */
  newBlank(onOpened?: () => void): Promise<void>;
  newFromMarkdown(markdown: string): Promise<void>;
  /** Starts a document from a start-screen template; `onOpened` as for `newBlank`. */
  newFromTemplate(id: DocsTemplateId, onOpened?: () => void): Promise<void>;
  /**
   * Opens a home file's content as a new unsaved document with track changes on (HOME-7: the
   * rabbit drafts on a copy, the file is never written); `onOpened` as for `newBlank`.
   */
  newDraftOf(path: string, name: string, onOpened?: () => void): Promise<void>;
  /** Back to the start screen (the home button, File > Close). Asks first when there are unsaved changes. */
  closeDocument(): Promise<void>;
  pending: PendingLeave | null;
  /** Saves the document, then continues: back home, or to the document that was asked for. */
  savePending(): Promise<void>;
  /** Drops the unsaved changes and continues. */
  discardPending(): void;
  /** Keeps the document open. */
  cancelPending(): void;
}

export interface DocumentActionOptions {
  /** Asks where in the home to save a new document; `onSaved` runs after it was written. */
  requestSaveAs: (onSaved: () => void) => void;
  /** Reads a home file (Ask a rabbit drafts on a copy of one). */
  readFile?: (path: string) => Promise<{ bytes: Uint8Array }>;
}

type Attempt = (discardChanges: boolean) => Promise<OpenResult>;

/** What the owner is told when an action threw instead of answering; never the error's own text. */
interface Failure {
  title: string;
  description: string;
}

const OPEN_FAILURE: Failure = { title: "The document could not be opened", description: "Try again, or choose another document." };
const CLOSE_FAILURE: Failure = { title: "The document could not be closed", description: "Try again." };

/** The failure of a new document; Markdown over the engine's limits says so. */
function createFailure(error: unknown): Failure {
  if (isOfficeError(error) && error.code === "limit_exceeded") {
    return { title: "The document could not be created", description: "The Markdown is too large for one document. Split it into smaller documents." };
  }
  return { title: "The document could not be created", description: "Try again." };
}

type FailureOf = (error: unknown) => Failure;
const openFailure: FailureOf = () => OPEN_FAILURE;
const closeFailure: FailureOf = () => CLOSE_FAILURE;

function titleFromMarkdown(markdown: string): string {
  const heading = /^#{1,6}\s+(.+)$/m.exec(markdown)?.[1]?.replace(/[*_`~[\]]/g, "").trim() ?? "";
  const safe = heading.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").slice(0, 80).trim();
  return safe === "" ? "Untitled" : safe;
}

export function useDocumentActions(handles: SessionHandles | null, author: string, options: DocumentActionOptions): DocumentActions {
  const toast = useToast();
  const session = handles?.session ?? null;
  // The question is about the document it was asked for; once another one is active it is dropped, so Save or Discard never act on that one.
  const [pending, setPending] = useDocumentBound<PendingLeave & { attempt: Attempt; path: string | null; failure: FailureOf }>(session);
  const recents = handles?.recents ?? null;
  const { requestSaveAs, readFile } = options;

  const settle = useCallback(
    (attempt: Attempt, path: string | null, failure: FailureOf, result: OpenResult): void => {
      if (session === null) return;
      if (result.status === "blocked") {
        const state = session.getState();
        setPending({ reason: result.reason, name: state.name, local: state.source === "local", busy: false, error: null, attempt, path, failure });
        return;
      }
      if (result.status !== "error") return;
      if (result.error.code === "not_found" && path !== null) void recents?.remove(path);
      // Without a document the start screen shows the session's error; with one, the document stays open.
      if (session.document !== null) toast.show({ title: "The document could not be opened", description: result.error.message, tone: "danger" });
    },
    [session, recents, toast, setPending],
  );

  // Bumped by every move; an import from this computer opens its copy only while it is still the newest.
  const generation = useRef(0);
  const claim = useCallback(() => {
    const ticket = ++generation.current;
    return () => generation.current === ticket;
  }, []);

  /** Runs an attempt and settles its answer. A throw (e.g. Markdown the engine refuses) is logged and shown as a fixed message. */
  const attemptAndSettle = useCallback(
    async (attempt: Attempt, path: string | null, failure: FailureOf, discardChanges: boolean): Promise<void> => {
      generation.current++;
      let result: OpenResult;
      try {
        result = await attempt(discardChanges);
      } catch (error) {
        console.warn("[docs] replacing the document failed", error instanceof Error ? error.name : error);
        toast.show({ ...failure(error), tone: "danger" });
        return;
      }
      settle(attempt, path, failure, result);
    },
    [settle, toast],
  );

  const run = useCallback(
    async (attempt: Attempt, path: string | null, failure: FailureOf): Promise<void> => {
      if (session === null) return;
      await attemptAndSettle(attempt, path, failure, false);
    },
    [session, attemptAndSettle],
  );

  const openPath = useCallback(
    async (path: string) => {
      if (!isDocxPath(path)) {
        toast.show({ title: "Docs opens .docx documents", description: "Open this file with another app.", tone: "warning" });
        return;
      }
      await run((discardChanges) => session!.open(path, { discardChanges }), path, openFailure);
    },
    [run, session, toast],
  );

  const openCopy = useCallback(
    async (path: string): Promise<OpenPathResult> => {
      if (session === null) return "superseded";
      const attempt: Attempt = (discardChanges) => session.open(path, { discardChanges });
      let result: OpenResult;
      try {
        result = await attempt(false);
      } catch (error) {
        console.warn("[docs] opening the saved copy failed", error instanceof Error ? error.name : error);
        return "failed";
      }
      if (result.status === "opened") return "opened";
      if (result.status === "superseded") return "superseded";
      if (result.status === "error") return "failed";
      // Blocked: the owner is asked about the current document, and the answer opens the copy or keeps it.
      settle(attempt, path, openFailure, result);
      return "kept";
    },
    [session, settle],
  );

  const openLocalFile = useCallback((file: LocalFileInput) => run((discardChanges) => session!.openLocal(file, { discardChanges }), null, openFailure), [run, session]);

  const newBlank = useCallback((onOpened?: () => void) => run(async (discardChanges) => {
    const result = await session!.createNew({ discardChanges });
    if (result.status === "opened") onOpened?.();
    return result;
  }, null, createFailure), [run, session]);

  const newFromMarkdown = useCallback(
    async (markdown: string) => {
      const source = markdown.slice(0, MAX_MARKDOWN_LENGTH);
      const title = titleFromMarkdown(source);
      await run((discardChanges) => session!.adopt(createDocxFromMarkdown(source, { title, author }), { name: title, discardChanges }), null, createFailure);
    },
    [run, session, author],
  );

  const newFromTemplate = useCallback(
    async (id: DocsTemplateId, onOpened?: () => void) => {
      const template = DOCS_TEMPLATES.find((entry) => entry.id === id);
      const markdown = template === undefined ? null : templateMarkdown(template.id, { author, date: new Date() });
      if (template === undefined || markdown === null) {
        await newBlank(onOpened);
        return;
      }
      await run(async (discardChanges) => {
        const result = await session!.adopt(createDocxFromMarkdown(markdown, { title: template.name, author }), { name: template.name, discardChanges });
        if (result.status === "opened") onOpened?.();
        return result;
      }, null, createFailure);
    },
    [run, session, author, newBlank],
  );

  const newDraftOf = useCallback((path: string, name: string, onOpened?: () => void) => run(async (discardChanges) => {
    if (readFile === undefined) throw new Error("no file reader");
    const doc = await openDocx((await readFile(path)).bytes);
    const result = await session!.adopt(doc, { name, discardChanges });
    if (result.status === "opened") {
      session!.setTracking(true);
      onOpened?.();
    }
    return result;
  }, null, openFailure), [run, session, readFile]);

  const closeDocument = useCallback(async () => {
    if (session === null) return;
    const attempt: Attempt = (discardChanges) => session.close({ discardChanges });
    const state = session.getState();
    // Closing never saves on its own: the owner chooses Save, Discard or Cancel.
    if (state.dirty) {
      setPending({ reason: state.conflict !== null ? "conflict" : "unsaved_changes", name: state.name, local: state.source === "local", busy: false, error: null, attempt, path: null, failure: closeFailure });
      return;
    }
    await run(attempt, null, closeFailure);
  }, [session, run, setPending]);

  const savePending = useCallback(async () => {
    if (session === null || pending === null || pending.busy) return;
    const current = pending;
    const documentKey = session.getState().documentKey;
    setPending({ ...current, busy: true, error: null });
    let outcome: Awaited<ReturnType<typeof saveForLeave>>;
    try {
      outcome = await saveForLeave(session);
    } catch (error) {
      console.warn("[docs] saving before leaving failed", error instanceof Error ? error.name : error);
      outcome = { status: "failed", message: SAVE_FAILED_MESSAGE };
    }
    // Another document became active meanwhile: the question was dropped and its leave is not for that one.
    if (session.getState().documentKey !== documentKey) return;
    if (outcome.status === "failed") {
      setPending({ ...current, busy: false, error: outcome.message });
      return;
    }
    setPending(null);
    if (outcome.status === "needs-path") requestSaveAs(() => void run(current.attempt, current.path, current.failure));
    else await run(current.attempt, current.path, current.failure);
  }, [session, pending, setPending, requestSaveAs, run]);

  const discardPending = useCallback(() => {
    if (pending === null || pending.busy) return;
    const current = pending;
    setPending(null);
    void attemptAndSettle(current.attempt, current.path, current.failure, true);
  }, [pending, setPending, attemptAndSettle]);

  const cancelPending = useCallback(() => setPending(null), [setPending]);

  const publicPending: PendingLeave | null = pending === null ? null : { reason: pending.reason, name: pending.name, local: pending.local, busy: pending.busy, error: pending.error };
  return { openPath, openLocalFile, claim, openCopy, newBlank, newFromMarkdown, newFromTemplate, newDraftOf, closeDocument, pending: publicPending, savePending, discardPending, cancelPending };
}
