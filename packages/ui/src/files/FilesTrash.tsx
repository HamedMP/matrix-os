"use client";

import { useEffect, useState } from "react";
import { File as FileGlyph, Folder, Trash2 } from "lucide-react";
import type { FilesTrashEntry } from "@matrix-os/contracts";
import { formatModified, parentFilePath } from "./file-presentation";
import type { FilesComputer } from "./files-provider";

type TrashState = { key: string; entries: FilesTrashEntry[] | null; failed: boolean };

function itemCount(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

/**
 * F-1 Trash on one computer (Figma 36.1 `3151:102833`): what was moved there, where it came from,
 * Put back, and Empty Trash behind an inline confirm. Put back never replaces anything.
 */
export function FilesTrashView({ computer, onRestored }: { computer: FilesComputer; onRestored?: () => void }) {
  const trash = computer.provider?.trash;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<TrashState>({ key: "", entries: null, failed: false });
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = `${computer.id}\u0000${revision}`;

  useEffect(() => {
    if (!trash) return;
    let cancelled = false;
    void trash.list().then((response) => {
      if (!cancelled) setState({ key, entries: response.entries, failed: false });
    }, (error: unknown) => {
      console.warn("[files] Trash didn't load:", error instanceof Error ? error.name : "UnknownError");
      if (!cancelled) setState({ key, entries: null, failed: true });
    });
    return () => { cancelled = true; };
  }, [key, trash]);

  if (!trash) return null;
  // While a reload runs, keep this computer's last list on screen rather than flashing it empty.
  const current = state.key.startsWith(`${computer.id}\u0000`) ? state : { entries: null, failed: false };
  const entries = current.entries ?? [];

  const putBack = (entry: FilesTrashEntry) => {
    setBusy(true);
    setNotice(null);
    void trash.restore(entry).then((outcome) => {
      if (outcome === "conflict") setNotice(`Something is already at ${entry.originalPath}. Move or rename it, then put this back.`);
      else if (outcome === "changed") setNotice("This item changed in Trash. The list is up to date now.");
      else onRestored?.();
    }, (error: unknown) => {
      console.warn("[files] Put back failed:", error instanceof Error ? error.name : "UnknownError");
      setNotice("Couldn't put it back. It's still in Trash.");
    }).finally(() => {
      setBusy(false);
      setRevision((value) => value + 1);
    });
  };

  const emptyTrash = () => {
    setBusy(true);
    setNotice(null);
    void trash.empty().then(() => setConfirming(false), (error: unknown) => {
      console.warn("[files] Empty Trash failed:", error instanceof Error ? error.name : "UnknownError");
      setNotice("Couldn't empty Trash. Some items may still be there.");
    }).finally(() => {
      setBusy(false);
      setRevision((value) => value + 1);
    });
  };

  return (
    <section aria-label={`Trash on ${computer.name}`} className="min-h-0 flex-1 overflow-y-auto p-2" data-files-collection="trash">
      <div className="flex items-center gap-2 px-2 pb-2">
        <p className="flex flex-1 items-center gap-2 text-[13px] font-medium">
          <Trash2 size={14} aria-hidden="true" />Trash · {computer.name}
        </p>
        {confirming ? (
          <>
            <button type="button" disabled={busy} onClick={emptyTrash}
              className="rounded-md px-2 py-0.5 text-[12px] font-medium disabled:opacity-40"
              style={{ color: "var(--danger-text, var(--destructive, #c2410c))" }}>
              Delete {itemCount(entries.length)} forever
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="rounded-md px-2 py-0.5 text-[12px] disabled:opacity-40">Cancel</button>
          </>
        ) : entries.length > 0 ? (
          <button type="button" disabled={busy} onClick={() => setConfirming(true)} className="rounded-md border px-2 py-0.5 text-[12px] disabled:opacity-40">Empty Trash</button>
        ) : null}
      </div>
      {notice ? <p role="status" aria-label="Trash notice" className="px-2 pb-2 text-[12px]">{notice}</p> : null}
      {current.failed ? <p role="status" className="px-2 text-[12px] opacity-60">Trash didn't load.</p> : null}
      {current.entries && entries.length === 0 ? <p role="status" className="px-2 text-[12px] opacity-60">Trash is empty</p> : null}
      <ul>
        {entries.map((entry) => {
          const from = parentFilePath(entry.originalPath) || "Home";
          return (
            <li key={entry.trashPath} aria-label={entry.name} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]">
              {entry.type === "directory" ? <Folder size={14} aria-hidden="true" className="opacity-60" /> : <FileGlyph size={14} aria-hidden="true" className="opacity-60" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]">{entry.name}</span>
                <span className="block truncate text-[11px] opacity-55">From {from} · {formatModified(entry.deletedAt)}</span>
              </span>
              <button type="button" aria-label={`Put back ${entry.name}`} disabled={busy} onClick={() => putBack(entry)}
                className="rounded-md border px-2 py-0.5 text-[12px] disabled:opacity-40">
                Put back
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
