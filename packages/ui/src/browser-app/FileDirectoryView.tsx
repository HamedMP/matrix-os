"use client";

import { File as FileGlyph, Folder, FolderUp } from "lucide-react";
import { useEffect, useState } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import { FilePreviewBody } from "../files/FilePreviewBody";
import type { FilesProvider } from "../files/files-provider";

const DIRECTORY_LIMIT = 500;

type ViewState =
  | { status: "loading" }
  | { status: "directory"; entries: FileEntry[]; more: boolean }
  | { status: "file" }
  | { status: "unavailable" };

function parentOf(path: string): string | null {
  if (path === "/" || path === "") return null;
  const index = path.lastIndexOf("/");
  if (index < 0) return "";
  return index === 0 ? "/" : path.slice(0, index);
}

function childOf(path: string, name: string): string {
  if (path === "/") return `/${name}`;
  return path ? `${path}/${name}` : name;
}

/**
 * C3: a `file://` address shown from the routing computer's own disk through
 * its Files API (never the Mac's disk, never the page view). A folder lists its
 * entries; a file shows its preview; anything the gateway refuses (outside the
 * home, denied, missing) says so instead of an empty page.
 */
export function FileDirectoryView({ provider, path, computerName, onNavigate }: {
  provider: FilesProvider | null;
  path: string;
  computerName: string;
  onNavigate: (path: string) => void;
}) {
  const [state, setState] = useState<ViewState>({ status: "loading" });
  useEffect(() => {
    if (!provider) return;
    const controller = new AbortController();
    void provider.list(path, { limit: DIRECTORY_LIMIT, signal: controller.signal }).then((page) => {
      if (!controller.signal.aborted) setState({ status: "directory", entries: page.entries, more: Boolean(page.nextCursor) });
    }, () => (provider.read ? provider.read(path, 1, controller.signal) : Promise.reject(new Error("no reads"))).then(
      () => { if (!controller.signal.aborted) setState({ status: "file" }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[browser] File address unavailable:", error instanceof Error ? error.name : "UnknownError");
        setState({ status: "unavailable" });
      },
    ));
    return () => controller.abort();
  }, [path, provider]);

  const parent = parentOf(path);
  const name = path.split("/").filter(Boolean).at(-1) ?? computerName;
  if (!provider || state.status === "unavailable") {
    return (
      <div role="status" className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center" data-browser-file-view="unavailable">
        <p className="text-[14px] font-medium">Can't open this path on {computerName}</p>
        <p className="max-w-[380px] text-[13px] opacity-60">Matrix shows files inside your home folder only. This path is outside it, isn't allowed, or doesn't exist.</p>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-browser-file-view={state.status}>
      <div className="flex items-center gap-2 border-b px-3 py-2 text-[13px]" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        {parent !== null ? (
          <button type="button" aria-label="Parent folder" className="rounded p-1 hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]" onClick={() => onNavigate(parent)}><FolderUp size={14} /></button>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        <span className="text-[12px] opacity-60">on {computerName}</span>
      </div>
      {state.status === "loading" ? <p role="status" className="p-3 text-[13px] opacity-60">Loading…</p> : null}
      {state.status === "file" ? (
        <div className="min-h-0 flex-1 overflow-auto p-4"><FilePreviewBody provider={provider} path={path} name={name} large /></div>
      ) : null}
      {state.status === "directory" ? (
        <ul aria-label={`Files in ${name}`} className="min-h-0 flex-1 overflow-y-auto py-1">
          {state.entries.length === 0 ? <li className="px-3 py-2 text-[13px] opacity-60">This folder is empty.</li> : null}
          {state.entries.map((entry) => (
            <li key={entry.name}>
              <button type="button" data-file-address={childOf(path, entry.name)} className="flex h-7 w-full items-center gap-2 px-3 text-left text-[13px] hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]" onClick={() => onNavigate(childOf(path, entry.name))}>
                {entry.type === "directory" ? <Folder size={14} aria-hidden="true" style={{ color: "var(--accent, #3b82f6)" }} /> : <FileGlyph size={14} aria-hidden="true" className="opacity-60" />}
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              </button>
            </li>
          ))}
          {state.more ? <li role="status" className="px-3 py-2 text-[12px] opacity-60">Showing the first {DIRECTORY_LIMIT}. Open the folder in Files to see everything.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
