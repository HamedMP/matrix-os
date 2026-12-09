"use client";

import { useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { formatFileSize } from "./file-presentation";
import { transferEta, type ConflictAction, type ConflictQuestion, type TransferProgress, type TransferResult } from "./transfer-relay";
import { Button } from "../Button";
import { IconButton } from "../studio/primitives/IconButton";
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
export function TransferPanel({ from, to, move, progress, result, onCancel, onDismiss }: {
  from: string;
  to: string;
  move: boolean;
  progress: TransferProgress | null;
  result: TransferResult | null;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const percent = progress && progress.totalBytes > 0 ? Math.round((progress.doneBytes / progress.totalBytes) * 100)
    : progress && progress.totalEntries > 0 ? Math.round((progress.doneEntries / progress.totalEntries) * 100) : 0;
  const eta = progress ? transferEta(progress, Date.now()) : null;
  return (
    <div role="status" aria-label="Transfer" data-files-transfer className="absolute bottom-3 right-3 z-10 rounded-xl border p-3 text-[12px] shadow-lg"
      style={{ width: 380, maxWidth: "calc(100% - 24px)", background: "var(--bg-surface, #fff)", borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
      <div data-transfer-title="" className="flex min-w-0 items-center gap-1 font-medium">
        <span className="shrink-0">{move ? "Moving" : "Copying"}{progress && progress.totalEntries > 0 ? ` ${count(progress.totalEntries, "item", "items")}` : ""} ·</span>
        <span className="truncate">{from}</span><ArrowRight size={12} aria-hidden="true" className="shrink-0" /><span className="truncate">{to}</span>
        {result ? <span className="ml-auto"><IconButton icon={X} label="Dismiss" onClick={onDismiss} /></span> : null}
      </div>
      {result ? (
        <p className="mt-1.5" data-transfer-result={result.status}>
          {result.status === "done" ? doneSummary(result)
            : result.status === "cancelled" ? `Cancelled · ${result.copied} copied`
              : `${result.failed.length} couldn't be copied${result.failed.some((entry) => entry.reason === "too_large") ? " (files over 10 MB need the direct transfer)" : ""}. The source is unchanged.`}
        </p>
      ) : (
        <>
          <div data-transfer-track="" className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: "var(--bg-hover, rgba(0,0,0,.08))" }}>
            <div data-transfer-bar="" className="h-full rounded-full" style={{ width: `${percent}%`, background: "var(--files-transfer-bar, var(--accent, #2563eb))" }} />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span data-transfer-meta="" className="opacity-70">{percent}% · {progress ? `${formatFileSize(progress.doneBytes, "file")} of ${formatFileSize(progress.totalBytes, "file")}` : "Preparing…"}{eta !== null ? ` · ${eta} s left` : ""}</span>
            <Button tone="studio" variant="ghost" size="sm" className="ml-auto" onClick={onCancel}>Cancel</Button>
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
        <Button tone="studio" variant="ghost" size="sm" onClick={() => onAnswer("skip", applyToAll)}>Skip</Button>
        <Button tone="studio" variant="outline" size="sm" onClick={() => onAnswer("keep_both", applyToAll)}>Keep both</Button>
        <Button tone="studio" variant="primary" size="sm" onClick={() => onAnswer("replace", applyToAll)}>Replace</Button>
      </DialogFooter>
    </Dialog>
  );
}
