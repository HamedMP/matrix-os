import React, { useEffect, useState } from "react";
import { LockKeyhole, MessageSquare, SquareTerminal } from "lucide-react";
import { deriveImportSources, IMPORT_MAIN_COMPUTER_NOTE, type ImportSourceRow } from "@matrix-os/contracts/growth";
import type { LocalChatLibraryState } from "./import-state.js";

/**
 * 3g.7 / 81.10 source list (spec 2793 R-IMP-1, R-IMP-3). Each row says where
 * it looks and what it found; counts come from the desktop's own discovery.
 * The count skeleton appears only after 150 ms. Export rows wait for export
 * import (D2) and say so.
 */
export interface ImportSourcesListProps {
  library: LocalChatLibraryState | null;
  exportsEnabled: boolean;
  deviceLabel?: string;
  onImportLocal?: (harness: "codex" | "claude") => void;
  onUpload?: (kind: "chatgpt_export" | "claude_export" | "gemini_takeout") => void;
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

function RowAction({ row, onImportLocal, onUpload }: { row: ImportSourceRow } & Pick<ImportSourcesListProps, "onImportLocal" | "onUpload">) {
  if (row.action === "upload") {
    return <button type="button" className="matrix-import-button" disabled={!row.enabled || !onUpload} onClick={() => onUpload?.(row.kind)}>Choose file</button>;
  }
  if (row.action === "import") {
    const harness = row.kind === "codex_local" ? "codex" : "claude";
    return <button type="button" className="matrix-import-button" disabled={row.state !== "found" || !onImportLocal} onClick={() => onImportLocal?.(harness)}>Import</button>;
  }
  return null;
}

export function ImportSourcesList({ library, exportsEnabled, deviceLabel, onImportLocal, onUpload }: ImportSourcesListProps) {
  const rows = deriveImportSources({
    discovery: library ? { loading: library.loading, error: Boolean(library.error), counts: countByHarness(library) } : null,
    exportsEnabled, ...(deviceLabel ? { deviceLabel } : {}),
  });
  const showSkeleton = useDelayed(Boolean(library?.loading));
  return <section className="matrix-import-sources-v2" aria-label="Import from">
    <header className="matrix-import-header"><h2>Import from</h2><p>Imported chats become searchable and can be continued with any harness.</p></header>
    <ul className="matrix-import-source-list">
      {rows.map(row => <li key={row.kind} className="matrix-import-source-row" data-state={"state" in row ? row.state : row.enabled ? "ready" : "soon"}>
        <span className="matrix-import-source-mark" aria-hidden="true">{row.kind.endsWith("_local") ? <SquareTerminal size={16}/> : <MessageSquare size={16}/>}</span>
        <span className="matrix-import-source-text">
          <strong>{row.title}</strong>
          {"state" in row && row.state === "counting" && !showSkeleton ? <small aria-hidden="true">&nbsp;</small> : <small>{row.detail}</small>}
        </span>
        <RowAction row={row} onImportLocal={onImportLocal} onUpload={onUpload}/>
      </li>)}
    </ul>
    <p className="matrix-import-note"><LockKeyhole size={14} aria-hidden="true"/> {IMPORT_MAIN_COMPUTER_NOTE}</p>
  </section>;
}
