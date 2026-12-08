"use client";

import { useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { formatFileSize } from "./file-presentation";
import { transferEta, type ConflictAction, type ConflictQuestion, type TransferProgress, type TransferResult } from "./transfer-relay";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { DialogFooter } from "../DialogFooter";
import { DialogTitle } from "../DialogTitle";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a finished transfer did. A move says what it left on the source: folders always stay, and so does any file that changed mid-move. */
function doneSummary(result: TransferResult): string {
  if (result.sourceFilesRemoved === undefined) return `Done · ${result.copied} copied${result.skipped ? `, ${result.skipped} skipped` : ""}`;
  const kept = result.sourceFilesKept ?? 0;
  return `Moved ${count(result.sourceFilesRemoved, "file", "files")}${result.sourceFoldersKept ? "; folders kept" : ""}${kept ? ` · ${kept} changed while moving and ${kept === 1 ? "was" : "were"} kept` : ""}`;
}

/** F-9 progress panel: route, %, bytes, ETA and Cancel (36.5). */
export function TransferPanel({ from, to, move, progress, result, putBack, onCancel, onDismiss, onPutOriginalsBack }: {
  from: string;
  to: string;
  move: boolean;
  progress: TransferProgress | null;
  result: TransferResult | null;
  putBack?: "running" | "done" | "failed";
  onCancel: () => void;
  onDismiss: () => void;
  /** After a move that trashed files: restore them on the source (the copies stay). */
  onPutOriginalsBack?: () => void;
}) {
  const canPutBack = Boolean(onPutOriginalsBack && result?.sourceTrashReceipts?.length) && putBack !== "done";
  const percent = progress && progress.totalBytes > 0 ? Math.round((progress.doneBytes / progress.totalBytes) * 100)
    : progress && progress.totalEntries > 0 ? Math.round((progress.doneEntries / progress.totalEntries) * 100) : 0;
  const eta = progress ? transferEta(progress, Date.now()) : null;
  return (
    <div role="status" aria-label="Transfer" data-files-transfer className="absolute bottom-3 right-3 z-10 w-[320px] rounded-xl border p-3 text-[12px] shadow-lg"
      style={{ background: "var(--bg-surface, #fff)", borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
      <div className="flex items-center gap-1.5 font-medium">
        <span className="truncate">{from}</span><ArrowRight size={12} aria-hidden="true" /><span className="truncate">{to}</span>
        <span className="ml-auto opacity-60">{move ? "Moving" : "Copying"}</span>
        {result ? <button type="button" aria-label="Dismiss" onClick={onDismiss}><X size={12} /></button> : null}
      </div>
      {result ? (
        <p className="mt-1.5" data-transfer-result={result.status}>
          {result.status === "done" ? doneSummary(result)
            : result.status === "cancelled" ? `Cancelled · ${result.copied} copied`
              : `${result.failed.length} couldn't be copied${result.failed.some((entry) => entry.reason === "too_large") ? " (files over 10 MB need the direct transfer)" : ""}. The source is unchanged.`}
          {putBack === "done" ? ` · Originals are back on ${from}; the copies on ${to} stay.` : null}
          {putBack === "failed" ? ` · Some originals couldn't be put back; they are in ${from}'s Trash.` : null}
          {canPutBack ? (
            <button type="button" className="ml-2 rounded border px-2 py-0.5" disabled={putBack === "running"} onClick={onPutOriginalsBack}>Put originals back</button>
          ) : null}
        </p>
      ) : (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: "var(--bg-hover, rgba(0,0,0,.08))" }}>
            <div className="h-full rounded-full" style={{ width: `${percent}%`, background: "var(--accent, #2563eb)" }} />
          </div>
          <div className="mt-1.5 flex items-center gap-2 opacity-70">
            <span>{percent}% · {progress ? `${formatFileSize(progress.doneBytes, "file")} of ${formatFileSize(progress.totalBytes, "file")}` : "Preparing…"}</span>
            {eta !== null ? <span>· about {eta} s left</span> : null}
            <button type="button" className="ml-auto rounded border px-2 py-0.5" onClick={onCancel}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}

/** F-10: Skip / Keep both / Replace, with "Apply to all N". */
export function ConflictDialog({ question, destName, onAnswer }: {
  question: ConflictQuestion;
  destName: string;
  onAnswer: (action: ConflictAction, applyToAll: boolean) => void;
}) {
  const [applyToAll, setApplyToAll] = useState(false);
  // The shared Dialog moves and traps focus; Escape skips this file.
  return (
    <Dialog open onClose={() => onAnswer("skip", false)} aria-label="File already exists">
      <DialogTitle>“{question.name}” already exists on {destName}</DialogTitle>
      <p className="mt-1 text-[12px] opacity-65">Choose what to do with the copy you're sending.</p>
      <label className="mt-3 flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={applyToAll} onChange={(event) => setApplyToAll(event.target.checked)} />
        Apply to all {question.remaining}
      </label>
      <DialogFooter>
        <Button variant="secondary" onClick={() => onAnswer("skip", applyToAll)}>Skip</Button>
        <Button variant="secondary" onClick={() => onAnswer("keep_both", applyToAll)}>Keep both</Button>
        <Button onClick={() => onAnswer("replace", applyToAll)}>Replace</Button>
      </DialogFooter>
    </Dialog>
  );
}
