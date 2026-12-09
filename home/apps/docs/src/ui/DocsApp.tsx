/**
 * The Docs app: one document session, the start screen or the open
 * document, the Open and Save dialogs, opening files from the computer (the
 * chooser or a drop on the window; a copy is saved to Documents and opened
 * from there), and "Open with" requests from Files.
 */

import { FileText } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { MatrixOSBridge, MatrixOSFiles } from "../../../_shared/matrix-os";
// The Word module alone: the root index would pull the workbook and formula engine into Docs.
import { openDocx } from "../../../_shared/office-engine/docx/index";
import {
  AppFrame,
  EmptyState,
  FileDropZone,
  LocalFileError,
  Spinner,
  createStartFolderMemory,
  importLocalFile,
  useOfficeHomeFlag,
  ShortcutSheet,
  useShortcutSheet,
  MOD_KEY,
  type ShortcutRow,
  pickLocalFile,
  useToast,
  type StartFolderMemory,
} from "../../../_shared/office-ui";
import { type LocalFileInput, downloadName } from "../session/index";
import { useSessionState } from "../editor/index";
import { MarkdownDialog, SaveAsDialog, UnsavedDialog } from "./dialogs";
import { useDocumentBound } from "./document-bound";
import { DocsWorkspace, type WorkspaceFileCommands } from "./DocsWorkspace";
import { FilePickerDialog } from "./FilePickerDialog";
import { DOCS_ACCEPT } from "./accept";
import { StartScreen } from "./StartScreen";
import { DocsHomeScreen } from "./DocsHome";
import { type ParagraphAnchor, type ResumeRequest } from "./home-anchor";
import type { DocsTemplateId } from "./templates";
import { type SessionHandles, useDocsSession, useDocumentActions, useRecentDocuments } from "./use-docs-session";
import { useOpenRequests } from "./use-open-requests";

export interface DocsAppProps {
  bridge: MatrixOSBridge | undefined;
  /** Author of the owner's revisions and comments. */
  author: string;
  autosave: boolean;
}

export function DocsApp({ bridge, author, autosave }: DocsAppProps) {
  const handles = useDocsSession(bridge, author, autosave);
  const files = bridge?.files;
  // The folder the owner last browsed, kept in Docs' own key-value store.
  const folderMemory = useMemo(() => createStartFolderMemory(bridge), [bridge]);
  if (files === undefined) {
    return (
      <AppFrame title="Docs" titleIcon={<FileText size={18} />}>
        <EmptyState icon={<FileText />} headline="Files are not available here" description="Docs needs access to the files in your home. Open it from the Matrix OS desktop." />
      </AppFrame>
    );
  }
  if (handles === null) {
    return (
      <AppFrame title="Docs" titleIcon={<FileText size={18} />}>
        <Spinner label="Starting Docs" />
      </AppFrame>
    );
  }
  return <DocsHome handles={handles} files={files} author={author} folderMemory={folderMemory} bridge={bridge} />;
}

/** Every Docs keyboard action, for the `?` sheet (spec 2788 X-4). */
const DOCS_SHORTCUTS: readonly ShortcutRow[] = [
  { label: "Save", keys: [[MOD_KEY, "S"]] },
  { label: "Find", keys: [[MOD_KEY, "F"]] },
  { label: "Find and replace", keys: [[MOD_KEY, "H"]] },
  { label: "Undo / redo", keys: [[MOD_KEY, "Z"], [MOD_KEY, "Shift", "Z"]] },
  // Mod+Shift+K works on every host (Mod+Shift+A is also accepted, but the browser takes it on Web).
  { label: "Ask about this (selection)", keys: [[MOD_KEY, "Shift", "K"]] },
  { label: "Next / previous change", keys: [["Alt", "Shift", "N"], ["Alt", "Shift", "P"]] },
  { label: "Accept / reject change", keys: [["Alt", "Shift", "A"], ["Alt", "Shift", "R"]] },
  { label: "Comment", keys: [["Alt", "Shift", "M"]] },
];

interface SaveAsRequest {
  mode: "save" | "copy";
  /** Runs after the document was written (for example: then close it). */
  after?: () => void;
}

function DocsHome({ handles, files, author, folderMemory, bridge }: { handles: SessionHandles; files: MatrixOSFiles; author: string; folderMemory: StartFolderMemory | undefined; bridge: MatrixOSBridge | undefined }) {
  const { session } = handles;
  // `studio_v2 && studio_v2_office` (spec 2788 HOME-1): only the start view depends on it, so a switch keeps the open document.
  const officeHomeOn = useOfficeHomeFlag(bridge) === true;
  const officeHome = bridge?.officeHome;
  const slotImport = useMemo(() => ({
    officeHome, readData: bridge?.readData, writeData: bridge?.writeData,
    listRecents: () => handles.recents?.listStrict() ?? Promise.resolve([]),
  }), [officeHome, bridge, handles.recents]);
  const toast = useToast();
  const state = useSessionState(session);
  // Save as and the picker belong to the document they were opened for: another one opening closes them.
  const [saveAs, setSaveAs] = useDocumentBound<SaveAsRequest>(session);
  const requestSaveAs = useCallback((after: () => void) => setSaveAs({ mode: "save", after }), [setSaveAs]);
  const actions = useDocumentActions(handles, author, { requestSaveAs, readFile: (path) => files.read(path) });
  const recents = useRecentDocuments(handles.recents, state.documentKey);
  const [markdownOpen, setMarkdownOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useShortcutSheet();
  // Resume from the home's Continue card belongs to the document it opened.
  const [resume, setResume] = useDocumentBound<ResumeRequest>(session);
  // Ask a rabbit belongs to the new document it created.
  const [rabbitPrompt, setRabbitPrompt] = useDocumentBound<{ prompt: string }>(session);
  /** Records where the owner leaves the document, for the home's Continue card (spec 2788 HOME-3). */
  // Bumped when an anchor write settles, so a home already showing reads the new Continue position.
  const [homeRefresh, setHomeRefresh] = useState(0);
  const recordAnchor = useCallback((left: { path: string; anchor: ParagraphAnchor }) => {
    if (!officeHomeOn || !officeHome) return;
    // Only the anchor: leaving a file must not move it above the one being opened (Codex P1).
    officeHome.touch({ path: left.path, anchor: left.anchor, intent: "anchor" }).then(
      () => setHomeRefresh((value) => value + 1),
      (error: unknown) => console.warn("docs: could not record where you left off", error instanceof Error ? error.name : error),
    );
  }, [officeHomeOn, officeHome]);
  const resolver = useRef<((path: string | null) => void) | null>(null);
  const settlePicker = useCallback((path: string | null) => {
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(path);
  }, []);
  const [pickerTitle, setPickerTitle] = useDocumentBound<string>(session, () => settlePicker(null));

  const pickDocument = useCallback(
    (options?: { title?: string }) =>
      new Promise<string | null>((resolve) => {
        settlePicker(null);
        resolver.current = resolve;
        setPickerTitle(options?.title ?? "Open a document");
      }),
    [settlePicker, setPickerTitle],
  );
  const finishPicker = useCallback(
    (path: string | null) => {
      setPickerTitle(null);
      settlePicker(path);
    },
    [setPickerTitle, settlePicker],
  );

  const { openPath, openLocalFile, claim, openCopy } = actions;
  const openWithPicker = useCallback(async () => {
    const path = await pickDocument();
    if (path !== null) await openPath(path);
  }, [pickDocument, openPath]);

  const rejectLocal = useCallback(
    (error: unknown) => {
      if (error instanceof LocalFileError) toast.show({ title: "The file could not be opened", description: error.message, tone: "danger" });
      else {
        console.warn("docs: reading a file from the computer failed", error instanceof Error ? error.name : error);
        toast.show({ title: "The file could not be opened", description: "Try again, or choose another file.", tone: "danger" });
      }
    },
    [toast],
  );
  /** Saves a copy to Documents (named `.docx`) and opens it there; a file Docs cannot open writes nothing and shows the usual error. */
  const importFile = useCallback(
    (file: LocalFileInput) =>
      importLocalFile(files, { name: downloadName(file.name), bytes: file.bytes }, {
        claim,
        check: async (local) => void (await openDocx(local.bytes)),
        openPath: openCopy,
        openLocal: openLocalFile,
        notify: (options) => void toast.show(options),
        log: (message, error) => console.warn(`[docs] ${message}`, error instanceof Error ? error.name : error),
      }),
    [files, claim, openCopy, openLocalFile, toast],
  );
  const openFromComputer = useCallback(async () => {
    try {
      const file = await pickLocalFile({ accept: DOCS_ACCEPT });
      if (file !== null) await importFile(file);
    } catch (error) {
      rejectLocal(error);
    }
  }, [importFile, rejectLocal]);

  useOpenRequests(files, (path) => void openPath(path));

  const commands: WorkspaceFileCommands = {
    home: () => void actions.closeDocument(),
    newBlank: () => void actions.newBlank(),
    newFromMarkdown: () => setMarkdownOpen(true),
    openFromMatrix: () => void openWithPicker(),
    openFromComputer: () => void openFromComputer(),
    saveAs: (mode) => setSaveAs({ mode }),
  };

  const copyToMatrix = saveAs?.mode === "copy" && state.source === "local";
  const hasDocument = session.document !== null && state.status !== "empty" && state.status !== "error";
  return (
    <>
      {hasDocument ? (
        <DocsWorkspace session={session} state={state} file={commands} pickDocument={pickDocument} resume={resume} onLeave={recordAnchor} askAbout={officeHomeOn} assistantStart={rabbitPrompt} />
      ) : officeHomeOn && officeHome ? (
        <DocsHomeScreen
          officeHome={officeHome}
          slotImport={slotImport}
          loading={state.status === "loading"}
          error={state.status === "error" ? state.error : null}
          onOpenPath={(path) => void openPath(path)}
          // Resume belongs to the file it was asked for: if another open replaced it meanwhile, drop it.
          onResume={(path, request) => void openPath(path).then(() => { if (session.getState().path === path) setResume(request); })}
          onOpenPicker={commands.openFromMatrix}
          onNewBlank={commands.newBlank}
          onTemplate={(id) => void actions.newFromTemplate(id)}
          // The prompt binds to the document this create opened, never to one a racing open put in its place.
          onAskRabbit={(prompt, source) => {
            const start = () => setRabbitPrompt({ prompt });
            // HOME-7: the named Home file is drafted on an unsaved copy (never written); a named template starts from it.
            if (source?.kind === "file") void actions.newDraftOf(source.item.path, `Copy of ${source.item.name}`, start);
            else if (source?.kind === "template") void actions.newFromTemplate(source.id as DocsTemplateId, start);
            else void actions.newBlank(start);
          }}
          onOpenLocal={commands.openFromComputer}
          onNewFromMarkdown={commands.newFromMarkdown}
          refreshKey={homeRefresh}
        />
      ) : (
        <StartScreen
          files={files}
          folderMemory={folderMemory}
          recents={recents.items}
          recentsLoading={recents.loading}
          onRemoveRecent={recents.remove}
          loading={state.status === "loading"}
          error={state.status === "error" ? state.error : null}
          onTemplate={(id) => void actions.newFromTemplate(id)}
          onOpenLocal={commands.openFromComputer}
          onNewFromMarkdown={commands.newFromMarkdown}
          onOpenPath={(path) => void openPath(path)}
        />
      )}
      <FileDropZone
        accept={DOCS_ACCEPT}
        label="Drop a Word document to open it"
        disabled={state.status === "loading"}
        onFile={(file) => void importFile(file)}
        onReject={rejectLocal}
      />
      <FilePickerDialog open={pickerTitle !== null} title={pickerTitle ?? undefined} files={files} memory={folderMemory} onPick={finishPicker} onClose={() => finishPicker(null)} />
      <MarkdownDialog open={markdownOpen} onClose={() => setMarkdownOpen(false)} onCreate={(markdown) => void actions.newFromMarkdown(markdown)} />
      <SaveAsDialog
        open={saveAs !== null}
        session={session}
        title={copyToMatrix ? "Save a copy to Matrix" : undefined}
        description={copyToMatrix ? "Choose where in your home to keep this document. You then edit it there, and it saves as you work." : undefined}
        onClose={() => setSaveAs(null)}
        onSaved={(path) => {
          const after = saveAs?.after;
          if (copyToMatrix) toast.show({ title: "Saved to Matrix", description: `Now editing ${path}.`, tone: "success" });
          after?.();
        }}
      />
      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} rows={DOCS_SHORTCUTS} />
      <UnsavedDialog pending={actions.pending} onSave={() => void actions.savePending()} onDiscard={actions.discardPending} onCancel={actions.cancelPending} />
    </>
  );
}
