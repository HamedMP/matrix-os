"use client";

import { useState, type ReactNode } from "react";
import { Activity, ArrowLeft, ArrowRight, BookOpen, Download, Globe, Lock, PanelLeft, RotateCw } from "lucide-react";
import { fileBrowserPath, fileBrowserUrl, normalizeBrowserUrl, type BrowserTab } from "@matrix-os/contracts";
import { Input } from "../Input";
import type { BrowserLibraryTab } from "./BrowserLibrary";

/** Browser icon buttons; under Studio, browser-app.css makes them the 24 px Figma Icon button `3030:129`. */
export const iconButton = "browser-icon-btn rounded p-1 hover:bg-[var(--bg-hover,rgba(0,0,0,.06))] disabled:opacity-30";

function AddressBar({ tab, onNavigate }: { tab: BrowserTab; onNavigate: (url: string) => void }) {
  const [draft, setDraft] = useState<{ tabId: string; url: string; value: string } | null>(null);
  const value = draft && draft.tabId === tab.tabId && draft.url === tab.url ? draft.value : tab.url;
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        const filePath = fileBrowserPath(value);
        const url = filePath !== null ? fileBrowserUrl(filePath) : normalizeBrowserUrl(value);
        if (url) { setDraft(null); onNavigate(url); }
      }}
    >
      <Input
        aria-label="Address"
        data-browser-url
        value={value}
        placeholder="Search or enter address"
        onChange={(event) => setDraft({ tabId: tab.tabId, url: tab.url, value: event.target.value })}
        className="w-full"
        style={{ height: 28, padding: "0 8px", fontSize: 13, background: "transparent", border: "none" }}
      />
    </form>
  );
}

/**
 * The active tab's toolbar: history buttons, the address (read-only for a streamed tab, typed in the
 * stream), its via chip, then the optional tools (network log, Library, annotate and extensions).
 */
export function BrowserToolbar({ tab, via, onNavigate, network, library, extras }: {
  tab: BrowserTab;
  via: ReactNode;
  onNavigate: (url: string) => void;
  /** C3 network log toggle; absent when the tab has none. */
  network?: { open: boolean; onToggle: () => void };
  /** 37.2 Library buttons; absent without a library source. */
  library?: { open: boolean; onOpen: (tab: BrowserLibraryTab) => void; onToggle: () => void };
  /** More tools at the right end (34.14 Annotate and Extensions). */
  extras?: ReactNode;
}) {
  return (
    <div data-browser-toolbar="" className="flex h-9 shrink-0 items-center gap-1 border-b px-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      <button type="button" aria-label="Back" className={iconButton} disabled><ArrowLeft size={14} /></button>
      <button type="button" aria-label="Forward" className={iconButton} disabled><ArrowRight size={14} /></button>
      <button type="button" aria-label="Reload" className={iconButton} disabled={tab.mode === "streamed"}><RotateCw size={14} /></button>
      <div data-browser-urlbar="" className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2" style={{ background: "var(--bg-hover, rgba(0,0,0,.04))" }}>
        {tab.url.startsWith("https://") || tab.url.startsWith("http://localhost") || tab.url.startsWith("http://127.")
          ? <Lock size={14} aria-hidden="true" className="shrink-0 opacity-60" />
          : <Globe size={14} aria-hidden="true" className="shrink-0 opacity-60" />}
        {tab.mode === "streamed" ? (
          <span className="min-w-0 flex-1 truncate opacity-70" data-browser-url>
            {tab.url || "Type the address in the streamed browser below"}
          </span>
        ) : (
          <AddressBar tab={tab} onNavigate={onNavigate} />
        )}
        {via}
      </div>
      {network ? (
        <button type="button" aria-pressed={network.open} className={iconButton} aria-label="Network" onClick={network.onToggle}><Activity size={14} /></button>
      ) : null}
      {extras}
      {library ? (
        <>
          <button type="button" className={iconButton} aria-label="Downloads" onClick={() => library.onOpen("downloads")}><Download size={14} /></button>
          <button type="button" className={iconButton} aria-label="Bookmarks" onClick={() => library.onOpen("bookmarks")}><BookOpen size={14} /></button>
          <button type="button" aria-pressed={library.open} className={iconButton} aria-label="Library"
            style={library.open ? { background: "var(--bg-selected, rgba(0,0,0,.08))" } : undefined}
            onClick={library.onToggle}>
            <PanelLeft size={14} />
          </button>
        </>
      ) : null}
    </div>
  );
}
