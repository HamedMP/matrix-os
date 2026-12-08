"use client";

import { ArrowRight, X } from "lucide-react";
import { formatFileSize } from "./file-presentation";
import { transferEta, type ConflictAction, type ConflictQuestion, type TransferProgress, type TransferResult } from "./transfer-relay";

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
    <div role="status" aria-label="Transfer" data-files-transfer className="absolute bottom-3 right-3 z-10 w-[320px] rounded-xl border p-3 text-[12px] shadow-lg"
      style={{ background: "var(--bg-surface, #fff)", borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
      <div className="flex items-center gap-1.5 font-medium">
        <span className="truncate">{from}</span><ArrowRight size={12} aria-hidden="true" /><span className="truncate">{to}</span>
        <span className="ml-auto opacity-60">{move ? "Moving" : "Copying"}</span>
        {result ? <button type="button" aria-label="Dismiss" onClick={onDismiss}><X size={12} /></button> : null}
      </div>
      {result ? (
        <p className="mt-1.5" data-transfer-result={result.status}>
          {result.status === "done" ? `Done · ${result.copied} copied${result.skipped ? `, ${result.skipped} skipped` : ""}${result.sourceRemoved ? " · source removed" : ""}${result.sourceChanged ? " · the source changed while moving, so it was kept" : ""}`
            : result.status === "cancelled" ? `Cancelled · ${result.copied} copied`
              : `${result.failed.length} couldn't be copied${result.failed.some((entry) => entry.reason === "too_large") ? " (files over 10 MB need the direct transfer)" : ""}. The source is unchanged.`}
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
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center" style={{ background: "rgba(0,0,0,.25)" }}>
      <form
        role="dialog"
        aria-label="File already exists"
        className="w-[380px] rounded-xl p-4 text-[13px] shadow-2xl"
        style={{ background: "var(--bg-surface, #fff)" }}
        onSubmit={(event) => event.preventDefault()}
      >
        <p className="font-semibold">“{question.name}” already exists on {destName}</p>
        <p className="mt-1 text-[12px] opacity-65">Choose what to do with the copy you're sending.</p>
        <label className="mt-3 flex items-center gap-2 text-[12px]">
          <input type="checkbox" name="applyToAll" />
          Apply to all {question.remaining}
        </label>
        <div className="mt-3 flex justify-end gap-2">
          {(["skip", "keep_both", "replace"] as const).map((action) => (
            <button
              key={action}
              type="button"
              className="rounded-md border px-3 py-1"
              onClick={(event) => {
                const applyToAll = (event.currentTarget.form?.elements.namedItem("applyToAll") as HTMLInputElement | null)?.checked ?? false;
                onAnswer(action, applyToAll);
              }}
            >
              {action === "skip" ? "Skip" : action === "keep_both" ? "Keep both" : "Replace"}
            </button>
          ))}
        </div>
      </form>
    </div>
  );
}
