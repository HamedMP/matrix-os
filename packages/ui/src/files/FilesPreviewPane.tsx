"use client";

import { useState } from "react";
import { Sparkles, SquareTerminal } from "lucide-react";
import type { FileEntry, FileVersionsResponse } from "@matrix-os/contracts";
import { fileKindLabel, formatFileSize, formatModified } from "./file-presentation";
import type { FilesComputer } from "./files-provider";
import { FilePreviewBody } from "./FilePreviewBody";

type VersionsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; result: FileVersionsResponse }
  | { status: "error" };

/** F-6 version history: list, and restore as a new version (so a restore can be undone). */
export function FileVersionsSection({ computer, path, onRestored }: { computer: FilesComputer; path: string; onRestored?: () => void }) {
  const versions = computer.provider?.versions;
  const [state, setState] = useState<{ path: string; value: VersionsState }>({ path, value: { status: "idle" } });
  const [restoring, setRestoring] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const current = state.path === path ? state.value : { status: "idle" as const };
  if (!versions) return null;

  const load = () => {
    setState({ path, value: { status: "loading" } });
    void versions.list(path).then(
      (result) => setState({ path, value: { status: "loaded", result } }),
      (error: unknown) => {
        console.warn("[files] Versions failed:", error instanceof Error ? error.name : "UnknownError");
        setState({ path, value: { status: "error" } });
      },
    );
  };

  const restore = (commit: string) => {
    setRestoring(commit);
    setNotice(null);
    void versions.restore(path, commit).then(() => {
      setNotice("Restored. The previous content is kept as a version.");
      load();
      onRestored?.();
    }, (error: unknown) => {
      console.warn("[files] Restore failed:", error instanceof Error ? error.name : "UnknownError");
      setNotice("Couldn't restore this version.");
    }).finally(() => setRestoring(null));
  };

  return (
    <section aria-label="Version history" className="mt-2 border-t pt-3" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      <div className="flex items-center justify-between">
        <p className="text-[12px] font-medium">Version history</p>
        {current.status === "idle" || current.status === "error" ? (
          <button type="button" className="text-[12px] underline-offset-2 hover:underline" onClick={load}>{current.status === "error" ? "Try again" : "Show"}</button>
        ) : null}
      </div>
      {current.status === "loading" ? <p role="status" className="mt-1 text-[12px] opacity-60">Loading versions…</p> : null}
      {current.status === "error" ? <p role="status" className="mt-1 text-[12px] opacity-60">Versions didn't load.</p> : null}
      {current.status === "loaded" && current.result.status === "no_history" ? <p role="status" className="mt-1 text-[12px] opacity-60">No versions yet</p> : null}
      {current.status === "loaded" && current.result.status === "ok" ? (
        current.result.versions.length === 0
          ? <p role="status" className="mt-1 text-[12px] opacity-60">No versions of this file yet</p>
          : (
            <ul className="mt-1 space-y-1">
              {current.result.versions.map((version, index) => (
                <li key={version.commit} className="flex items-center gap-2 text-[12px]">
                  <span className="min-w-0 flex-1 truncate" title={version.message}>{formatModified(version.date)} · {version.message}</span>
                  {index === 0 ? <span className="opacity-50">Current</span> : (
                    <button type="button" disabled={restoring !== null} className="rounded border px-1.5 disabled:opacity-40" onClick={() => restore(version.commit)}>
                      {restoring === version.commit ? "Restoring…" : "Restore"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )
      ) : null}
      {notice ? <p role="status" className="mt-1 text-[12px]">{notice}</p> : null}
    </section>
  );
}

/** The preview pane next to the list (36.1) and its Get info facts (F-6). */
export function FilesPreviewPane({ computer, path, entry, onOpen, onAskAgent, onOpenTerminal }: {
  computer: FilesComputer;
  path: string;
  entry: FileEntry;
  onOpen: () => void;
  /** WS-5 "Ask agent about this file" (36.1 `3151:102632`); hidden when absent. */
  onAskAgent?: () => void;
  /** WS-1 "Open terminal here" (36.1 `3151:102641`): the folder itself, or the file's folder. */
  onOpenTerminal?: () => void;
}) {
  // A restore changes the file's bytes under the same path: re-read the preview.
  const [contentRevision, setContentRevision] = useState(0);
  return (
    <aside aria-label={`Preview of ${entry.name}`} className="flex w-[300px] shrink-0 flex-col gap-2 overflow-y-auto border-l p-4" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      <p className="truncate text-[15px] font-semibold">{entry.name}</p>
      <p className="text-[12px] opacity-60">{fileKindLabel(entry)} · {formatFileSize(entry.size, entry.type)} · {computer.name}</p>
      {entry.type === "file" ? <FilePreviewBody key={contentRevision} provider={computer.provider} path={path} name={entry.name} /> : null}
      <dl className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-1 text-[12px]">
        <dt className="opacity-55">Where</dt><dd className="min-w-0 break-all">{computer.name} · {path}</dd>
        <dt className="opacity-55">Modified</dt><dd>{formatModified(entry.modified)}</dd>
        {entry.created ? <><dt className="opacity-55">Created</dt><dd>{formatModified(entry.created)}</dd></> : null}
      </dl>
      <button type="button" className="self-start rounded-md border px-3 py-1 text-[13px]" onClick={onOpen}>
        {entry.type === "directory" ? "Open folder" : "Open"}
      </button>
      {onAskAgent ? (
        <button type="button" onClick={onAskAgent}
          className="inline-flex h-6 items-center gap-1.5 self-start rounded-lg border px-2 text-[12px] font-medium"
          style={{ background: "var(--bg-surface, var(--background, #fff))", borderColor: "var(--border-strong, rgba(0,0,0,.16))" }}>
          <Sparkles size={12} aria-hidden="true" />Ask agent about this file
        </button>
      ) : null}
      {onOpenTerminal ? (
        <button type="button" onClick={onOpenTerminal}
          className="inline-flex h-6 items-center gap-1.5 self-start rounded-lg px-2 text-[12px] font-medium hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]">
          <SquareTerminal size={12} aria-hidden="true" />Open terminal here
        </button>
      ) : null}
      {entry.type === "file" ? <FileVersionsSection computer={computer} path={path} onRestored={() => setContentRevision((revision) => revision + 1)} /> : null}
    </aside>
  );
}
