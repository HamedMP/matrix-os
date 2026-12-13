/**
 * The Compare tab of the Docs side panel: pick another version of the open
 * document (from Files, or a file from this device), and the differences
 * open as a new, unsaved document with tracked changes in the markup view.
 * The card answers "Did anything substantive change?" from the engine's
 * classification and lists the changes with jump links.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DragEvent } from "react";
import type { BridgeFileEntry, MatrixOSFiles } from "../../../../_shared/matrix-os";
import { Badge, EmptyState, Spinner, useOfficeHomeFlag, type OfficeHomeBridge } from "../../../../_shared/office-ui";
import { earlierVersions, sameBytes, siblingCandidates, siblingFolder, versionsApiOf, type FileVersionEntry, type FilesVersionsApi } from "./version-sources";
import { MAX_COMPARE_BYTES, applyComparison, compareWithBytes, compareWithFile, prepareComparison, prepareComparisonWithFile } from "../../compare/index";
import type { CompareFlowResult, ComparePrepareResult, PreparedComparison } from "../../compare/index";
import type { DocumentEditorController, ViewMode } from "../../editor/index";
import type { DocumentSession } from "../../session/index";
import { CompareSummaryCard } from "./CompareSummaryCard";
import "./compare.css";

export interface ComparePanelProps {
  session: DocumentSession;
  editor: DocumentEditorController | null;
  /** Asks the owner to choose a `.docx` in their home. Resolves null when cancelled. */
  pickDocument?: (options?: { title?: string }) => Promise<string | null>;
  onClose?: () => void;
  readOnly?: boolean;
  review?: unknown;
  /** The workspace's view switch, so Find, exports and the ribbon follow the markup view too. Default: the editor's own. */
  setViewMode?: (mode: ViewMode) => void;
  /** Default `window.MatrixOS.files`. */
  files?: Pick<MatrixOSFiles, "read"> & Partial<Pick<MatrixOSFiles, "list">>;
  /** "Compare with" suggestions (spec 2788 OFF-2), on with `studio_v2_office`. Default: the host's flag. */
  suggestVersions?: boolean;
  /** Opens the app's Save as for the open document, which an edited document with no file in the home needs before Apply. */
  saveAs?: () => void;
}

type PanelState =
  | { status: "idle" }
  | { status: "working" }
  /** Built, not opened (spec 2788 OFF-2): nothing changes until the owner applies it. */
  | { status: "preview"; prepared: PreparedComparison }
  | { status: "done"; result: Extract<CompareFlowResult, { status: "compared" }> }
  | { status: "error"; message: string; documentKey: number };

const DOCX = /\.docx$/i;

function hostBridge(): OfficeHomeBridge | undefined {
  return typeof window === "undefined" ? undefined : (window.MatrixOS as OfficeHomeBridge | undefined);
}

/** Sibling files of the open document that share its stem, listed once per open document. */
function useSiblings(path: string | null, files: Partial<Pick<MatrixOSFiles, "list">> | undefined, enabled: boolean): BridgeFileEntry[] {
  const [found, setFound] = useState<{ path: string; entries: BridgeFileEntry[] } | null>(null);
  useEffect(() => {
    if (!enabled || path === null || typeof files?.list !== "function") return undefined;
    let live = true;
    files.list(siblingFolder(path)).then(
      (listing) => { if (live) setFound({ path, entries: siblingCandidates(path, listing.entries) }); },
      (error: unknown) => console.warn("docs compare: the folder could not be listed", error instanceof Error ? error.name : error),
    );
    return () => { live = false; };
  }, [path, files, enabled]);
  // Flag off: the shipped panel, even if suggestions were loaded while it was on.
  return enabled && found !== null && found.path === path ? found.entries : [];
}

/** Earlier versions of the open document from WS-9, when the host has them. */
/**
 * Versions of the open document from WS-9, when the host has them. The newest is
 * hidden only when its bytes equal the saved file (nothing to compare); a failed
 * read keeps it rather than hiding the one useful comparison.
 */
async function newestIsSaved(api: FilesVersionsApi, files: Pick<MatrixOSFiles, "read"> | undefined, path: string, newest: FileVersionEntry | undefined, openVersion: string | null): Promise<boolean> {
  if (!newest || !files) return false;
  try {
    const [version, saved] = await Promise.all([api.read(path, newest.commit), files.read(path)]);
    // Only while the disk still holds the file this session opened: if it was replaced since,
    // the clean editor's baseline is older and the newest commit is a useful comparison.
    if (openVersion === null || saved.version !== openVersion) return false;
    return sameBytes(version.bytes, saved.bytes);
  } catch (error: unknown) {
    console.warn("docs compare: the newest version could not be checked", error instanceof Error ? error.name : error);
    return false;
  }
}

function useVersions(path: string | null, api: FilesVersionsApi | null, files: Pick<MatrixOSFiles, "read"> | undefined, enabled: boolean, dirty: boolean, openVersion: string | null): FileVersionEntry[] {
  const [found, setFound] = useState<{ path: string; versions: FileVersionEntry[] } | null>(null);
  useEffect(() => {
    if (!enabled || path === null || api === null) return undefined;
    let live = true;
    api.list(path, { limit: 11 }).then(
      async (reply) => {
        const newest = reply.status === "ok" ? reply.versions[0] : undefined;
        // With unsaved edits Compare uses the edited document, so even a commit equal to the file on disk is useful.
        const saved = !dirty && await newestIsSaved(api, files, path, newest, openVersion);
        if (live) setFound({ path, versions: earlierVersions(reply, saved) });
      },
      (error: unknown) => console.warn("docs compare: versions are unavailable", error instanceof Error ? error.name : error),
    );
    return () => { live = false; };
  }, [path, api, files, enabled, dirty, openVersion]);
  return enabled && found !== null && found.path === path ? found.versions : [];
}

function bridgeFiles(): Pick<MatrixOSFiles, "read"> | undefined {
  const files = typeof window === "undefined" ? undefined : window.MatrixOS?.files;
  return files !== undefined && typeof files.read === "function" ? files : undefined;
}

export function ComparePanel({ session, editor, pickDocument, files, setViewMode, suggestVersions, saveAs }: ComparePanelProps) {
  const [state, setState] = useState<PanelState>({ status: "idle" });
  // Re-render when a document is opened or closed elsewhere.
  const { documentKey: openKey, path: openPath, dirty: openDirty, version: openVersion } = useSyncExternalStore(session.subscribe, session.getState);
  const officeOn = useOfficeHomeFlag(hostBridge()) === true;
  const versionsApi = versionsApiOf(files ?? (hostBridge() as { files?: unknown } | undefined)?.files);
  const versions = useVersions(openPath, versionsApi, files ?? bridgeFiles(), suggestVersions ?? officeOn, openDirty, openVersion);
  const siblings = useSiblings(openPath, files ?? (hostBridge() as { files?: Partial<Pick<MatrixOSFiles, "list">> } | undefined)?.files, suggestVersions ?? officeOn);
  const input = useRef<HTMLInputElement>(null);
  const log = (message: string, error: unknown) => console.warn(message, error);
  const hasDocument = session.document !== null;
  const working = state.status === "working";
  // The answer and its jump links describe the comparison document; once another one is open they no longer apply.
  const result = state.status === "done" && state.result.documentKey === openKey && hasDocument ? state.result : null;
  // A preview applies only to the document it was built from, unedited since.
  const preview = state.status === "preview" && state.prepared.documentKey === openKey && session.editMark() === state.prepared.editMark && hasDocument
    ? state.prepared : null;
  // So is a failure note: it stays with the document it was about.
  const error = state.status === "error" && state.documentKey === openKey ? state.message : null;

  const finish = (result: CompareFlowResult) => {
    if (result.status === "failed") {
      setState({ status: "error", message: result.message, documentKey: session.getState().documentKey });
      return;
    }
    if (setViewMode !== undefined) setViewMode("markup");
    else editor?.setViewMode("markup");
    setState({ status: "done", result });
  };

  // With the office flag on, a comparison is a preview until the owner applies it (spec 2788 OFF-2):
  // opening the result leaves the original, which would save its unsaved edits without a click.
  const previewFirst = suggestVersions ?? officeOn;

  const run = async (work: () => Promise<CompareFlowResult | ComparePrepareResult>) => {
    setState({ status: "working" });
    try {
      const outcome = await work();
      if (outcome.status === "prepared") setState({ status: "preview", prepared: outcome });
      else finish(outcome);
    } catch (error) {
      log("docs compare: the comparison failed", error instanceof Error ? error.name : error);
      setState({ status: "error", message: "The comparison could not be made. Try again.", documentKey: session.getState().documentKey });
    }
  };

  // Each flow takes the open document's key and edit mark before its first slow step, so a result
  // for a document the owner has since left or edited is dropped instead of replacing the one now open.
  const mark = () => ({ documentKey: session.getState().documentKey, editMark: session.editMark() });

  const fromFile = (taken: { documentKey: number; editMark: number }, path: string) => {
    const deps = { session, ...taken, files: files ?? bridgeFiles(), log };
    return previewFirst ? prepareComparisonWithFile(deps, path) : compareWithFile(deps, path);
  };

  const fromBytes = (taken: { documentKey: number; editMark: number }, bytes: Uint8Array, name: string) => {
    const deps = { session, ...taken, log };
    return previewFirst ? prepareComparison(deps, bytes, name) : compareWithBytes(deps, bytes, name);
  };

  const chooseFromFiles = async () => {
    if (pickDocument === undefined) return;
    const taken = mark();
    const path = await pickDocument({ title: "Compare with another version" });
    if (path === null) return;
    await run(() => fromFile(taken, path));
  };

  const compareWithPath = async (path: string) => {
    const taken = mark();
    await run(() => fromFile(taken, path));
  };

  const compareWithVersion = async (api: FilesVersionsApi, path: string, version: FileVersionEntry) => {
    const taken = mark();
    const name = `${path.slice(path.lastIndexOf("/") + 1)} (${new Date(version.date).toLocaleDateString()})`;
    await run(async () => fromBytes(taken, (await api.read(path, version.commit)).bytes, name));
  };

  const apply = async (prepared: PreparedComparison, saveOriginal: boolean) => {
    await run(() => applyComparison(session, prepared, { saveOriginal, log }));
  };

  const compareFile = async (file: File | undefined) => {
    if (file === undefined) return;
    if (!DOCX.test(file.name)) {
      setState({ status: "error", message: "Choose a Word document (.docx).", documentKey: session.getState().documentKey });
      return;
    }
    // Refused before its bytes are read: reading a very large file could stall the app on its own.
    if (file.size > MAX_COMPARE_BYTES) {
      setState({ status: "error", message: "That file is too large to compare.", documentKey: session.getState().documentKey });
      return;
    }
    const taken = mark();
    await run(async () => fromBytes(taken, new Uint8Array(await file.arrayBuffer()), file.name));
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!working && hasDocument) void compareFile(event.dataTransfer.files[0]);
  };

  if (!hasDocument) {
    return <EmptyState headline="Nothing to compare yet" description="Open a document, then compare it with another version." />;
  }

  return (
    <div className="docs-compare" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <section className="docs-compare__pick" aria-label="Choose the other version">
        <h3 className="docs-compare__title">Compare with another version</h3>
        <p className="docs-compare__hint">
          The open document is the original. The differences open as a new document with tracked changes; the files stay as they are.
        </p>
        {versions.length > 0 && versionsApi !== null && openPath !== null && (
          <div className="docs-compare__with">
            <h4 className="docs-compare__subtitle">Earlier versions</h4>
            <ul className="docs-compare__siblings">
              {versions.map((version) => (
                <li key={version.commit}>
                  <button type="button" className="docs-compare__sibling" disabled={working} onClick={() => void compareWithVersion(versionsApi, openPath, version)}>
                    <span className="docs-compare__sibling-name">{version.message || "Saved version"}</span>
                    <span className="docs-compare__hint">{new Date(version.date).toLocaleString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {siblings.length > 0 && (
          <div className="docs-compare__with">
            <h4 className="docs-compare__subtitle">Compare with</h4>
            <ul className="docs-compare__siblings">
              {siblings.map((entry) => (
                <li key={entry.path}>
                  <button type="button" className="docs-compare__sibling" disabled={working} onClick={() => void compareWithPath(entry.path)}>
                    <span className="docs-compare__sibling-name">{entry.name}</span>
                    <span className="docs-compare__hint">{new Date(entry.modifiedAt).toLocaleDateString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="docs-compare__actions">
          {pickDocument !== undefined && (
            <button type="button" className="oui-button oui-button--primary" disabled={working || !hasDocument} onClick={() => void chooseFromFiles()}>
              Choose from Files…
            </button>
          )}
          <button type="button" className="oui-button" disabled={working || !hasDocument} onClick={() => input.current?.click()}>
            From this device…
          </button>
          <input
            ref={input}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="oui-sr-only"
            aria-label="Word document to compare with"
            tabIndex={-1}
            onChange={(event) => {
              void compareFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
        <p className="docs-compare__hint">You can also drop a .docx file here.</p>
      </section>
      {working && <Spinner label="Comparing the documents" />}
      {error !== null && (
        <p role="alert" className="docs-compare__error">
          <Badge tone="danger">Could not compare</Badge> {error}
        </p>
      )}
      {preview !== null && (
        <>
          <CompareSummaryCard result={preview} />
          <div className="docs-compare__actions">
            {!openDirty ? (
              <button type="button" className="oui-button oui-button--primary" disabled={working} onClick={() => void apply(preview, false)}>Apply as tracked changes</button>
            ) : openPath === null ? (
              // Opening the comparison leaves this document; with no file to save to, its edits are saved somewhere first.
              saveAs !== undefined && <button type="button" className="oui-button oui-button--primary" disabled={working} onClick={saveAs}>Save as…</button>
            ) : (
              <button type="button" className="oui-button oui-button--primary" disabled={working} onClick={() => void apply(preview, true)}>Save changes and apply</button>
            )}
            <button type="button" className="oui-button" disabled={working} onClick={() => setState({ status: "idle" })}>Discard</button>
          </div>
          {openDirty && (
            <p className="docs-compare__hint">
              {openPath === null
                ? "This document has no file in your home yet. Save it first, so your edits are kept; then apply the comparison as a new document."
                : "Your unsaved edits are saved to this document first, then the comparison opens as a new document."}
            </p>
          )}
        </>
      )}
      {result !== null && <CompareSummaryCard result={result} onJump={(blockId) => editor?.scrollTo(blockId)} />}
    </div>
  );
}

export default ComparePanel;
