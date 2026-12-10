"use client";

import { useEffect, useState } from "react";
import { Bookmark, Download, FolderOpen, History } from "lucide-react";
import { formatFileSize, formatModified } from "../files/file-presentation";

/** A bookmark or history entry, remembered with the computer it was opened through. */
export interface BrowserLibraryItem {
  id: string;
  title: string;
  url: string;
  computerId: string;
  /** ISO time of the visit (history). */
  at?: string;
}

/** A finished download, saved on the computer that routed the tab. */
export interface BrowserDownload {
  id: string;
  name: string;
  size: number;
  computerId: string;
  /** Home-relative path on that computer. */
  path: string;
}

/** 37.2 Library source. Hosts wire it to their computers; without one the Browser has no Library. */
export interface BrowserLibrary {
  bookmarks(): Promise<BrowserLibraryItem[]>;
  history(): Promise<BrowserLibraryItem[]>;
  downloads(): Promise<BrowserDownload[]>;
  /** Opens the Downloads folder in Files; the button is hidden when absent. */
  openDownloadsInFiles?(): void;
}

export type BrowserLibraryTab = "bookmarks" | "history" | "downloads";

const TABS: Array<{ id: BrowserLibraryTab; label: string }> = [
  { id: "bookmarks", label: "Bookmarks" },
  { id: "history", label: "History" },
  { id: "downloads", label: "Downloads" },
];

const EMPTY: Record<BrowserLibraryTab, string> = {
  bookmarks: "No bookmarks yet",
  history: "Nothing visited yet",
  downloads: "No downloads yet",
};

type Loaded =
  | { tab: BrowserLibraryTab; status: "loading" }
  | { tab: BrowserLibraryTab; status: "failed" }
  | { tab: "downloads"; status: "loaded"; rows: BrowserDownload[] }
  | { tab: "bookmarks" | "history"; status: "loaded"; rows: BrowserLibraryItem[] };

const ROW = "flex w-full items-center gap-2 border-b px-3 py-2 text-left";
const BORDER = { borderColor: "var(--border-subtle, rgba(0,0,0,.08))" };

/** The Library pane (Figma 37.2 `3149:103801`): page tabs, then the chosen list. */
export function BrowserLibraryPane({ library, tab, onTabChange, computerName, onOpenItem }: {
  library: BrowserLibrary;
  tab: BrowserLibraryTab;
  onTabChange: (tab: BrowserLibraryTab) => void;
  computerName: (computerId: string) => string;
  onOpenItem: (item: BrowserLibraryItem) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ tab, status: "loading" });
  useEffect(() => {
    let cancelled = false;
    const done = (next: Loaded) => { if (!cancelled) setLoaded(next); };
    const fail = (error: unknown) => {
      console.warn("[browser] Library didn't load:", error instanceof Error ? error.name : "UnknownError");
      done({ tab, status: "failed" });
    };
    if (tab === "downloads") void library.downloads().then((rows) => done({ tab, status: "loaded", rows }), fail);
    else void (tab === "bookmarks" ? library.bookmarks() : library.history()).then((rows) => done({ tab, status: "loaded", rows }), fail);
    return () => { cancelled = true; };
  }, [library, tab]);
  const current: Loaded = loaded.tab === tab ? loaded : { tab, status: "loading" };

  return (
    <aside aria-label="Library" className="flex w-[380px] shrink-0 flex-col border-r" style={{ ...BORDER, background: "var(--bg-surface, var(--background, #fff))" }}>
      <div role="tablist" aria-label="Library" className="flex shrink-0 gap-1.5 border-b px-2.5 py-2" style={BORDER}>
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => onTabChange(id)}
            className="flex h-8 items-center px-0.5 text-[13px] font-medium tracking-[0.01em]"
            style={tab === id
              ? { color: "var(--text-primary, var(--foreground))", borderBottom: "2px solid var(--text-primary, var(--foreground))" }
              : { color: "var(--text-secondary, var(--muted-foreground))" }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {current.status === "loading" ? <p role="status" className="px-3 py-2 text-[12px] opacity-60">Loading…</p> : null}
        {current.status === "failed" ? <p role="status" className="px-3 py-2 text-[12px] opacity-60">This list didn't load.</p> : null}
        {current.status === "loaded" && current.rows.length === 0 ? <p role="status" className="px-3 py-2 text-[12px] opacity-60">{EMPTY[tab]}</p> : null}
        {current.status === "loaded" && current.tab === "downloads" ? (
          <>
            <ul>
              {current.rows.map((download) => (
                <li key={download.id} aria-label={download.name} className={ROW} style={BORDER}>
                  <Download size={14} aria-hidden="true" className="shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{download.name}</span>
                  <span className="shrink-0 text-[11px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>
                    {formatFileSize(download.size, "file")} · saved on {computerName(download.computerId)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex flex-col items-start gap-1 p-3">
              <p className="text-[12px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>Downloads save to the routing computer. Move them with Files.</p>
              {library.openDownloadsInFiles ? (
                <button type="button" onClick={() => library.openDownloadsInFiles?.()}
                  className="inline-flex h-6 items-center gap-1.5 rounded-lg border px-2 text-[12px] font-medium"
                  style={{ background: "var(--bg-surface, var(--background, #fff))", borderColor: "var(--border-strong, rgba(0,0,0,.16))" }}>
                  <FolderOpen size={12} aria-hidden="true" />Open in Files
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        {current.status === "loaded" && current.tab !== "downloads" ? (
          <ul>
            {current.rows.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => onOpenItem(item)} className={`${ROW} hover:bg-[var(--bg-hover,rgba(0,0,0,.04))]`} style={BORDER}>
                  {tab === "bookmarks" ? <Bookmark size={14} aria-hidden="true" className="shrink-0 opacity-70" /> : <History size={14} aria-hidden="true" className="shrink-0 opacity-70" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium">{item.title}</span>
                    <span className="block truncate text-[11px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>{item.url}</span>
                  </span>
                  <span className="shrink-0 text-[11px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>
                    {item.at ? `${formatModified(item.at)} · ` : ""}via {computerName(item.computerId)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </aside>
  );
}
