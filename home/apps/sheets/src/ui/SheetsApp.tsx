/**
 * The Sheets shell: the start screen or the open workbook, opening files
 * that Files asks for (on load and while running) or that come from this
 * computer (picked or dropped), and the dialogs for opening, importing,
 * saving to Matrix and leaving unsaved edits.
 */
import { Table } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AppFrame, FileDropZone, MOD_KEY, ShortcutSheet, Spinner, aiAccessMessage, useShortcutSheet, type ShortcutRow, createStartFolderMemory, downloadBytes, useAiAccess, useOfficeHomeFlag } from "../../../_shared/office-ui";
import type { OpenRequest } from "../../../_shared/matrix-os";
import { bridgeSheetsAi } from "../agent";
import { SessionHost, createRecentFiles, fileName, type SessionDeps } from "../session";
import { logFailure, type SheetsBridge } from "./bridge";
import { LOCAL_ACCEPT, useDocumentFlow } from "./document-flow";
import type { Download } from "./file-actions";
import { FilePicker } from "./FilePicker";
import type { ResumeRequest } from "./home-anchor";
import { createPendingReports, useLeaveRecorder } from "./use-continue-cell";
import { useHostState } from "./hooks";
import { ImportCsvDialog } from "./ImportCsvDialog";
import { OpenError } from "./OpenError";
import { SaveAsDialog } from "./SaveAsDialog";
import { TabLookStore } from "./sheet-tabs-model";
import { StartScreen } from "./StartScreen";
import { SheetsHomeScreen } from "./SheetsHome";
import type { SheetsTemplateId } from "./templates";
import { UnsavedDialog } from "./UnsavedDialog";
import { Workbench, type WorkbenchFiles } from "./Workbench";

export interface SheetsAppProps {
  bridge: SheetsBridge;
  /** Overrides for the session (timers, clock, autosave delay), for tests. */
  sessionDeps?: Partial<SessionDeps>;
  /** A host made by the caller, for tests that read the open session. */
  host?: SessionHost;
  /** Saves a file on this computer. Default: a download through the browser. */
  download?: Download;
}

/** Every Sheets keyboard action, for the `?` sheet (spec 2788 X-4). */
const SHEETS_SHORTCUTS: readonly ShortcutRow[] = [
  { label: "Save", keys: [[MOD_KEY, "S"]] },
  { label: "Find", keys: [[MOD_KEY, "F"]] },
  { label: "Undo / redo", keys: [[MOD_KEY, "Z"], [MOD_KEY, "Shift", "Z"]] },
  { label: "Edit the cell", keys: [["Enter"], ["F2"]] },
  { label: "Move between cells", keys: [["Tab"], ["Shift", "Tab"]] },
  // Mod+Shift+K works on every host (Mod+Shift+A is also accepted, but the browser takes it on Web).
  { label: "Ask about this (cell)", keys: [[MOD_KEY, "Shift", "K"]] },
];

/** `openRequest()` hands a request out once, so every mount of the app shares one call per bridge. */
const firstRequests = new WeakMap<object, Promise<OpenRequest | null>>();

function firstOpenRequest(files: SheetsBridge["files"]): Promise<OpenRequest | null> {
  let pending = firstRequests.get(files);
  if (pending === undefined) {
    pending = typeof files.openRequest === "function" ? files.openRequest().catch((error: unknown) => {
      logFailure("open request failed", error);
      return null;
    }) : Promise.resolve(null);
    firstRequests.set(files, pending);
  }
  return pending;
}

const sessionKeys = new WeakMap<object, number>();
let nextSessionKey = 1;

/** A React key per session, so each workbook starts with fresh panels and find state. */
function sessionKey(session: object): number {
  let key = sessionKeys.get(session);
  if (key === undefined) {
    key = nextSessionKey++;
    sessionKeys.set(session, key);
  }
  return key;
}

export function SheetsApp({ bridge, sessionDeps, host: givenHost, download = downloadBytes }: SheetsAppProps) {
  const officeHome = bridge.officeHome;
  // Bumped when an open or save report settles, so a Home already showing reads the new attribution (Codex r9).
  const [reportedKey, setReportedKey] = useState(0);
  const [reports] = useState(createPendingReports);
  const host = useMemo(() => givenHost ?? new SessionHost({
    files: bridge.files, db: bridge.db ?? null, log: logFailure,
    ...(officeHome ? {
      recentsMirror: (path: string, kind: "open" | "saved-as" | "saved", editedAt?: string) => {
        const sent = officeHome.touch({
          path,
          intent: kind === "saved" ? "save" : "open",
          ...(kind === "saved-as" ? { edited: true } : {}),
          ...(editedAt === undefined ? {} : { editedAt }),
        }).then((reply) => { setReportedKey((value) => value + 1); return reply; });
        reports.track(path, sent);
        return sent;
      },
    } : {}),
    ...sessionDeps,
  }), [givenHost, bridge, sessionDeps, officeHome, reports]);
  // `studio_v2 && studio_v2_office` (spec 2788 HOME-1): only the start view depends on it.
  const officeHomeOn = useOfficeHomeFlag(bridge) === true;
  const recents = useMemo(() => createRecentFiles(bridge.db ?? null, { log: logFailure }), [bridge]);
  const tabLooks = useMemo(() => new TabLookStore(bridge, logFailure), [bridge]);
  // The folder the owner last browsed, kept in Sheets' own key-value store.
  const folderMemory = useMemo(() => createStartFolderMemory(bridge, logFailure), [bridge]);
  const ai = useMemo(() => bridgeSheetsAi({ MatrixOS: bridge }), [bridge]);
  // The host answers only apps the owner allowed: ask before offering the assistant.
  const aiAccess = useAiAccess(bridge, undefined, logFailure);
  const hostState = useHostState(host);
  const flow = useDocumentFlow(host, recents, download, bridge.files);
  const { run, openFromComputer, requestSaveAs } = flow;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useShortcutSheet();
  // Ask a rabbit (HOME-7): the request waits for the new workbook, then belongs to it.
  const [rabbit, setRabbit] = useState<{ prompt: string; session: object | null } | null>(null);
  // Resume from the home's Continue card (HOME-3) belongs to the workbook it opened, never to one a racing open put in its place.
  const [resume, setResume] = useState<{ request: ResumeRequest; session: object } | null>(null);
  const { onLeave, refreshKey: homeRefresh } = useLeaveRecorder(officeHomeOn ? officeHome : undefined, reports);

  useEffect(() => {
    let live = true;
    void firstOpenRequest(bridge.files).then((request) => {
      if (live && request !== null) void run({ kind: "open", path: request.path });
    });
    const stop = typeof bridge.files.onOpenRequest === "function" ? bridge.files.onOpenRequest((request) => void run({ kind: "open", path: request.path })) : () => undefined;
    return () => {
      live = false;
      stop();
    };
  }, [bridge, run]);

  // Pending edits are written when the window goes away.
  useEffect(() => () => void host.session?.flush(), [host]);

  const files = useMemo<WorkbenchFiles>(
    () => ({
      newWorkbook: () => void run({ kind: "new" }),
      openFromMatrix: () => setPickerOpen(true),
      openFromComputer,
      importCsv: () => setImportOpen(true),
      saveAs: requestSaveAs,
      close: () => void run({ kind: "close" }),
      holdEditor: (session, commit) => host.holdEditor(session, commit),
    }),
    [run, openFromComputer, requestSaveAs, host],
  );

  const session = hostState.session;
  const sessionState = session?.getState() ?? null;
  const dialogs = (
    <>
      <FilePicker
        open={pickerOpen}
        files={bridge.files}
        memory={folderMemory}
        onCancel={() => setPickerOpen(false)}
        onPick={(path) => {
          setPickerOpen(false);
          void run({ kind: "open", path });
        }}
      />
      <ImportCsvDialog
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onImport={(rows) => {
          setImportOpen(false);
          void run({ kind: "new", rows });
        }}
      />
      <SaveAsDialog
        key={flow.saveAs === null ? "closed" : `${flow.saveAs.purpose}-${sessionState?.name ?? ""}`}
        open={flow.saveAs !== null && session !== null}
        title={flow.saveAs?.purpose === "copy" ? "Save a copy to Matrix" : "Save workbook"}
        initialName={(sessionState?.name ?? "Untitled.xlsx").replace(/\.(csv|tsv)$/i, ".xlsx")}
        onCancel={flow.cancelSaveAs}
        onSave={flow.submitSaveAs}
      />
      <UnsavedDialog state={sessionState} open={flow.pending !== null} onSave={() => void flow.savePending()} onDiscard={flow.discardPending} onCancel={flow.cancelPending} />
      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} rows={SHEETS_SHORTCUTS} />
      <FileDropZone accept={LOCAL_ACCEPT} onFile={flow.openLocalFile} onReject={flow.rejectLocalFile} label="Drop a spreadsheet to open it" />
    </>
  );

  if (session !== null) {
    return (
      <>
        <Workbench key={sessionKey(session)} session={session} tabLooks={tabLooks} ai={ai} aiAccess={aiAccess} files={files} download={download} askAbout={officeHomeOn}
          assistantStart={rabbit !== null && rabbit.session === session ? rabbit : null}
          resume={resume !== null && resume.session === session ? resume.request : null}
          onLeave={onLeave} />
        {dialogs}
      </>
    );
  }

  const error = hostState.error;
  if (officeHomeOn && officeHome && hostState.opening === null && error === null) {
    return (
      <>
        <SheetsHomeScreen
          officeHome={officeHome}
          bridge={bridge}
          recents={recents}
          opening={hostState.opening !== null}
          onOpenPath={(path) => void run({ kind: "open", path })}
          onOpenPicker={() => setPickerOpen(true)}
          onTemplate={(template) => void run({ kind: "new", template })}
          onImport={() => setImportOpen(true)}
          aiHint={aiAccess === "available" || aiAccess === "checking" ? null : aiAccessMessage(ai === null ? "unavailable" : aiAccess, "Sheets", "sheets")}
          onOpenLocal={openFromComputer}
          onResume={(path, request) => void run({ kind: "open", path, onOpened: (opened) => setResume({ request, session: opened }) })}
          refreshKey={homeRefresh + reportedKey}
          onAskRabbit={(prompt, source) => {
            // The request belongs to the workbook this create opened, never to one a racing open put in its place.
            // HOME-7: a named Home file is drafted on an unsaved copy (never written); a named template starts from it.
            const onOpened = (session: object) => setRabbit({ prompt, session });
            const from = source?.kind === "file" ? { draftOf: { path: source.item.path, name: `Copy of ${source.item.name.replace(/\.[^.]+$/, "")}.xlsx` } }
              : source?.kind === "template" ? { template: source.id as SheetsTemplateId } : {};
            void run({ kind: "new", ...from, onOpened });
          }}
        />
        {dialogs}
      </>
    );
  }
  return (
    <AppFrame className="sheets-app" title="Sheets" titleIcon={<Table size={18} />}>
      {hostState.opening !== null ? (
        <div className="sheets-opening">
          <Spinner label={`Opening ${fileName(hostState.opening)}`} />
          <span>Opening {fileName(hostState.opening)}</span>
        </div>
      ) : error !== null ? (
        <OpenError code={error.code} path={error.path} onRetry={() => void run({ kind: "open", path: error.path })} onBack={() => void host.close()} />
      ) : (
        <StartScreen
          recents={recents}
          files={bridge.files}
          folderMemory={folderMemory}
          opening={hostState.opening}
          onTemplate={(template) => void run({ kind: "new", template })}
          onOpenLocal={openFromComputer}
          onImport={() => setImportOpen(true)}
          onOpenPath={(path) => void run({ kind: "open", path })}
        />
      )}
      {dialogs}
    </AppFrame>
  );
}
