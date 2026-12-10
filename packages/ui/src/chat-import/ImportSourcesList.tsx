import React, { useEffect, useRef, useState } from "react";
import { LockKeyhole, MessageSquare, SquareTerminal } from "lucide-react";
import { deriveImportSources, IMPORT_MAIN_COMPUTER_NOTE, type ExportSourceKind, type ImportSourceRow } from "@matrix-os/contracts/growth";
import type { LocalChatLibraryState } from "./import-state.js";
import { OnboardingExportChoices } from "./OnboardingExportChoices.js";

/**
 * 3g.7 / 81.10 source list (spec 2793 R-IMP-1, R-IMP-3). Each row says where
 * it looks and what it found; counts come from the desktop's own discovery.
 * The count skeleton appears only after 150 ms. Export rows that work (D2:
 * ChatGPT) open a file picker; the others say "coming soon".
 */
export interface ImportSourcesListProps {
  library: LocalChatLibraryState | null;
  exportsEnabled: boolean | readonly ExportSourceKind[];
  deviceLabel?: string;
  onImportLocal?: (harness: "codex" | "claude") => void;
  /** Called with the chosen file; absent (or busy) leaves the row's button disabled. */
  onUploadFile?: (kind: ExportSourceKind, file: File) => void;
  onboarding?: { selected: ExportSourceKind; onSelect: (source: ExportSourceKind) => void };
}

function countByHarness(library: LocalChatLibraryState): Partial<Record<"codex" | "claude", number>> {
  const counts: Partial<Record<"codex" | "claude", number>> = {};
  for (const source of library.sources) {
    if (source.harness === "codex" || source.harness === "claude") counts[source.harness] = (counts[source.harness] ?? 0) + 1;
  }
  return counts;
}

function useDelayed(active: boolean, ms = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return shown;
}

function UploadButton({ kind, enabled, onUploadFile }: { kind: ExportSourceKind; enabled: boolean; onUploadFile: ImportSourcesListProps["onUploadFile"] }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" accept={kind === "claude_export" ? ".zip,.json,application/zip,application/json" : ".zip,application/zip"} hidden aria-hidden="true" tabIndex={-1}
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onUploadFile?.(kind, file); }}/>
    <button type="button" className="matrix-import-button" disabled={!enabled || !onUploadFile} onClick={() => input.current?.click()}>Choose file</button>
  </>;
}

function RowAction({ row, onImportLocal, onUploadFile }: { row: ImportSourceRow } & Pick<ImportSourcesListProps, "onImportLocal" | "onUploadFile">) {
  if (row.action === "upload") return <UploadButton kind={row.kind} enabled={row.enabled} onUploadFile={onUploadFile}/>;
  if (row.action === "import") {
    const harness = row.kind === "codex_local" ? "codex" : "claude";
    return <button type="button" className="matrix-import-button" disabled={row.state !== "found" || !onImportLocal} onClick={() => onImportLocal?.(harness)}>Import</button>;
  }
  return null;
}

export function ImportSourcesList({ library, exportsEnabled, deviceLabel, onImportLocal, onUploadFile, onboarding }: ImportSourcesListProps) {
  const rows = deriveImportSources({
    discovery: library ? { loading: library.loading, error: Boolean(library.error), counts: countByHarness(library) } : null,
    exportsEnabled, ...(deviceLabel ? { deviceLabel } : {}),
  });
  const showSkeleton = useDelayed(Boolean(library?.loading));
  if (onboarding) return <OnboardingExportChoices rows={rows} {...onboarding} />;
  return <section className="matrix-import-sources-v2" aria-label="Import from">
    <header className="matrix-import-header"><h2>Import from</h2><p>Imported chats become searchable and can be continued with any harness.</p></header>
    <ul className="matrix-import-source-list">
      {rows.map(row => <li key={row.kind} className="matrix-import-source-row" data-state={"state" in row ? row.state : row.enabled ? "ready" : "soon"}>
        <span className="matrix-import-source-mark" aria-hidden="true">{row.kind.endsWith("_local") ? <SquareTerminal size={16}/> : <MessageSquare size={16}/>}</span>
        <span className="matrix-import-source-text">
          <strong>{row.title}</strong>
          {"state" in row && row.state === "counting" && !showSkeleton ? <small aria-hidden="true">&nbsp;</small> : <small>{row.detail}</small>}
        </span>
        <RowAction row={row} onImportLocal={onImportLocal} onUploadFile={onUploadFile}/>
      </li>)}
    </ul>
    <p className="matrix-import-note"><LockKeyhole size={14} aria-hidden="true"/> {IMPORT_MAIN_COMPUTER_NOTE}</p>
  </section>;
}
