/**
 * Moving between documents: opening from Matrix or from this computer (a
 * file from this computer is saved as a copy to Documents and opened from
 * there; see `importLocalFile`), starting a new workbook, going back to the start screen, and the two
 * questions that can come up on the way (edits that are not saved, and
 * where in Matrix to save).
 *
 * The host saves a Matrix document's edits by itself before it leaves it.
 * Only edits it cannot save (a new workbook, a local document, a failed
 * write) stop the move: the owner then picks Save, Discard or Cancel. A
 * failed save keeps the document open and shows why. Both questions belong
 * to the workbook they were asked for and are dropped when another one is
 * shown (see `useSessionBound`).
 */
import { useCallback, useRef } from "react";
import { LocalFileError, type LocalCopyFiles, type LocalFile, type OpenPathResult, importLocalFile, pickLocalFile, useToast } from "../../../_shared/office-ui";
import { type RecentFiles, type SessionHost, checkLocalSheetFile, fileName } from "../session";
import type { Workbook } from "../session/engine";
import { logFailure } from "./bridge";
import { type Download, describeSave, saveDocument } from "./file-actions";
import { useSessionBound } from "./session-bound";
import { type SheetsTemplateId, buildTemplate, sheetsTemplate } from "./templates";

export type DocumentAction =
  /** `onOpened` runs only when this workbook opened, with its session (Resume binds to it); never for a blocked or superseded open. */
  | { kind: "open"; path: string; onOpened?: (session: object) => void }
  /** `onOpened` runs only when this new workbook opened (also after Discard), with its session; never for a blocked or superseded one. */
  | { kind: "new"; rows?: string[][]; template?: SheetsTemplateId; draftOf?: { path: string; name: string }; onOpened?: (session: object) => void }
  | { kind: "local"; name: string; bytes: Uint8Array }
  | { kind: "close" };

/** What "Open from this computer" and dropping a file accept. */
export const LOCAL_ACCEPT: readonly string[] = [".xlsx", ".csv", ".tsv"];

export interface SaveAsRequest {
  purpose: "save" | "copy";
  /** Runs after the save worked, e.g. the close that asked for it. */
  then: DocumentAction | null;
}

export interface DocumentFlow {
  run(action: DocumentAction, discardUnsaved?: boolean): Promise<void>;
  /** The move waiting on the unsaved-edits question, or null. */
  pending: DocumentAction | null;
  cancelPending(): void;
  discardPending(): void;
  savePending(): Promise<void>;
  saveAs: SaveAsRequest | null;
  requestSaveAs(purpose: "save" | "copy"): void;
  cancelSaveAs(): void;
  /** Resolves with a message when saving failed, or null when it worked. */
  submitSaveAs(path: string): Promise<string | null>;
  /** Opens the system file chooser; call from a click or key handler. */
  openFromComputer(): void;
  /** Saves a copy of the file to Documents and opens it there; opens it from this computer only when the copy fails. */
  openLocalFile(file: LocalFile): void;
  rejectLocalFile(error: LocalFileError): void;
}

/** Name and starting content of a new workbook: imported rows, a template, or blank. */
function newWorkbookOptions(action: { rows?: string[][]; template?: SheetsTemplateId }): { name?: string; template?: () => Workbook | null } {
  if (action.rows) return { name: "Imported.xlsx" };
  const template = action.template === undefined ? null : sheetsTemplate(action.template);
  if (template === null || template.id === "blank") return {};
  return { name: template.name, template: () => buildTemplate(template.id) };
}

export function useDocumentFlow(host: SessionHost, recents: RecentFiles, download: Download, files: LocalCopyFiles): DocumentFlow {
  const toast = useToast();
  const { value: pending, set: setPending, current: currentPending } = useSessionBound<DocumentAction>(host);
  const { value: saveAs, set: setSaveAs, current: currentSaveAs } = useSessionBound<SaveAsRequest>(host);
  const notify = useCallback((message: string, tone: "info" | "success" | "warning" | "danger" = "info") => void toast.show({ title: message, tone }), [toast]);

  // Bumped by every move the owner asks for; an import from this computer opens its copy only while it is still the newest.
  const generation = useRef(0);

  /** Carries out a move without counting it as a new one. `quiet` leaves a failed open unreported, for a caller that falls back. */
  const perform = useCallback(
    async (action: DocumentAction, discardUnsaved: boolean, quiet: boolean): Promise<OpenPathResult> => {
      if (action.kind === "close") {
        // The start screen lists the document it comes back from.
        const session = host.session;
        const path = session?.getState().path ?? null;
        if (path !== null && !discardUnsaved) await recents.touch(path);
        // Another workbook took the window while the list was updated: this Close was not asked for it.
        if (host.session !== session) return "superseded";
        // A refused cell editor keeps its text and message on screen: nothing else to ask.
        const closed = await host.close({ discardUnsaved });
        if (closed.status === "unsaved") setPending(action);
        return closed.status === "closed" ? "opened" : closed.status === "superseded" ? "superseded" : "kept";
      }
      const result =
        action.kind === "open"
          ? await host.open(action.path, { discardUnsaved })
          : action.kind === "local"
            ? await host.openLocal(action.name, action.bytes, { discardUnsaved })
            : action.draftOf
              ? await host.openDraftOf(action.draftOf.path, { discardUnsaved, name: action.draftOf.name })
              : await host.openNew({ discardUnsaved, ...newWorkbookOptions(action) });
      if (result.status === "unsaved") {
        setPending(action);
        return "kept";
      }
      // The cell editor refused its text and shows why; the move stops there.
      if (result.status === "editing") return "kept";
      if (result.status === "superseded") return "superseded";
      if (result.status === "error") {
        if (quiet) return "failed";
        if (action.kind === "open") {
          if (result.code === "not_found") void recents.remove(action.path);
          // With a workbook still open, the error view is not shown: say it here.
          if (host.session !== null) toast.show({ title: `${fileName(action.path)} could not be opened`, description: result.message, tone: "danger" });
        } else {
          // A file from this computer, or the home file an Ask a rabbit draft was copying.
          const name = action.kind === "local" ? action.name : action.draftOf?.path;
          if (name !== undefined) toast.show({ title: `${fileName(name)} could not be opened`, description: result.message, tone: "danger" });
        }
        return "failed";
      }
      if (result.status === "opened" && action.kind === "new" && action.rows !== undefined) {
        const session = result.session;
        const imported = session.setInputs(session.getState().activeSheetId, { row: 0, col: 0 }, action.rows, "Import CSV");
        if (!imported.ok) toast.show({ title: "The text could not be imported", description: imported.message, tone: "danger" });
      }
      if (result.status === "opened" && (action.kind === "new" || action.kind === "open")) action.onOpened?.(result.session);
      return "opened";
    },
    [host, recents, toast, setPending],
  );

  const run = useCallback(
    async (action: DocumentAction, discardUnsaved = false): Promise<void> => {
      generation.current++;
      await perform(action, discardUnsaved, false);
    },
    [perform],
  );

  const savePending = useCallback(async (): Promise<void> => {
    // Read now, not from the render: a question asked for another workbook is never answered for this one.
    const action = currentPending();
    setPending(null);
    const session = host.session;
    if (action === null || session === null) return;
    const result = await saveDocument(session, download, notify);
    if (host.session !== session) return;
    if (result === "saved") await run(action);
    else if (result === "needs-path") setSaveAs({ purpose: "save", then: action });
  }, [currentPending, setPending, setSaveAs, host, download, notify, run]);

  const submitSaveAs = useCallback(
    async (path: string): Promise<string | null> => {
      const session = host.session;
      const request = currentSaveAs();
      if (session === null || request === null) {
        setSaveAs(null);
        return null;
      }
      const outcome = await session.saveAs(path);
      // Another workbook took the window while this one was written: its own question is not answered here.
      if (host.session !== session) return null;
      if (outcome.status === "saved") {
        setSaveAs(null);
        const text = describeSave(outcome);
        if (text !== null) notify(text.message, text.tone);
        if (request.then !== null) await run(request.then);
        return null;
      }
      if (outcome.status === "error") return outcome.code === "exists" ? "A file with that name already exists in this folder." : outcome.message;
      return describeSave(outcome)?.message ?? null;
    },
    [host, currentSaveAs, setSaveAs, notify, run],
  );

  const requestSaveAs = useCallback((purpose: "save" | "copy") => setSaveAs({ purpose, then: null }), [setSaveAs]);
  const rejectLocalFile = useCallback((error: LocalFileError) => notify(error.message, "danger"), [notify]);
  const openLocalFile = useCallback(
    (file: LocalFile) =>
      void importLocalFile(files, file, {
        claim: () => {
          const ticket = ++generation.current;
          return () => generation.current === ticket;
        },
        check: (local) => checkLocalSheetFile(local.name, local.bytes),
        openPath: (path) => perform({ kind: "open", path }, false, true),
        openLocal: (local) => run({ kind: "local", name: local.name, bytes: local.bytes }),
        notify: (options) => void toast.show(options),
        log: logFailure,
      }),
    [files, perform, run, toast],
  );

  const openFromComputer = useCallback(() => {
    pickLocalFile({ accept: LOCAL_ACCEPT }).then(
      (file) => {
        if (file !== null) openLocalFile(file);
      },
      (error: unknown) => {
        if (error instanceof LocalFileError) rejectLocalFile(error);
        else logFailure("local file pick failed", error);
      },
    );
  }, [openLocalFile, rejectLocalFile]);

  return {
    run,
    pending,
    cancelPending: () => setPending(null),
    discardPending: () => {
      const action = currentPending();
      setPending(null);
      if (action !== null) void run(action, true);
    },
    savePending,
    saveAs,
    requestSaveAs,
    cancelSaveAs: () => setSaveAs(null),
    submitSaveAs,
    openFromComputer,
    openLocalFile,
    rejectLocalFile,
  };
}
