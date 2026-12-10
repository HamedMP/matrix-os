"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { TEXT_SEARCH_MAX_MATCHES, type FilesTextSearchMatch, type FilesTextSearchResult } from "@matrix-os/contracts";
import type { FilesComputer } from "./files-provider";
import { Input } from "../Input";

type SearchState =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "done"; result: FilesTextSearchResult }
  | { status: "error" };

function Highlighted({ match }: { match: FilesTextSearchMatch }) {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of [...match.ranges].sort((left, right) => left[0] - right[0])) {
    if (start < cursor) continue;
    if (start > cursor) parts.push({ text: match.text.slice(cursor, start), hit: false });
    parts.push({ text: match.text.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < match.text.length) parts.push({ text: match.text.slice(cursor), hit: false });
  return (
    <span data-search-text="" className="truncate font-mono text-[12px]">
      {parts.map((part, index) => part.hit
        // eslint-disable-next-line react/no-array-index-key
        ? <mark key={index} data-search-mark="" className="rounded-sm px-0.5" style={{ background: "color-mix(in srgb, var(--accent, #2563eb) 25%, transparent)", color: "inherit" }}>{part.text}</mark>
        // eslint-disable-next-line react/no-array-index-key
        : <span key={index}>{part.text}</span>)}
    </span>
  );
}

const toggle = "rounded px-1.5 py-0.5 text-[11px] font-mono";

/**
 * F-16 Studio right panel, Search tab (3b.14): project-wide text search on the
 * project's computer with case, whole-word and regex toggles; results grouped
 * by file with highlighted matches. Enter or click opens the file at the line.
 */
export function ProjectSearchPanel({ computer, root, onOpenAt }: {
  computer: FilesComputer;
  /** The project folder, home-relative. */
  root: string;
  onOpenAt: (path: string, line: number) => void;
}) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [state, setState] = useState<SearchState>({ status: "idle" });
  // Collapsed file groups (Figma 3b.14 chevrons); reset with each new search.
  const [collapsed, setCollapsed] = useState<{ key: string; paths: string[] }>({ key: "", paths: [] });

  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim().slice(0, 500)), 250);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    const textSearch = computer.provider?.textSearch;
    if (!query || !textSearch) { setState({ status: "idle" }); return; }
    const controller = new AbortController();
    setState({ status: "searching" });
    void textSearch({ q: query, path: root, caseSensitive, wholeWord, regex }, controller.signal).then(
      (result) => { if (!controller.signal.aborted) setState({ status: "done", result }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[files] Text search failed:", error instanceof Error ? error.name : "UnknownError");
        setState({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [caseSensitive, computer, query, regex, root, wholeWord]);

  const result = state.status === "done" ? state.result : null;
  const searchKey = `${query}\u0000${caseSensitive}\u0000${wholeWord}\u0000${regex}`;
  const collapsedPaths = collapsed.key === searchKey ? collapsed.paths : [];
  const toggleGroup = (path: string) => setCollapsed({ key: searchKey, paths: collapsedPaths.includes(path) ? collapsedPaths.filter((entry) => entry !== path) : [...collapsedPaths, path] });
  const scopeName = root.split("/").filter(Boolean).at(-1) ?? computer.name;
  return (
    <section aria-label="Search" className="flex h-full min-h-0 flex-col text-[13px]" data-project-search>
      <div data-search-query="" className="flex flex-wrap items-center gap-1 border-b p-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        <Input
          type="search"
          aria-label="Search in project"
          placeholder="Search"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          tone="studio"
          className="psearch-input"
          data-search-input=""
        />
        <div data-search-toggles="" className="flex items-center gap-1">
        <button type="button" aria-label="Match case" aria-pressed={caseSensitive} className={toggle} style={{ background: caseSensitive ? "var(--bg-selected, rgba(0,0,0,.1))" : undefined }} onClick={() => setCaseSensitive((value) => !value)}>Aa</button>
        <button type="button" aria-label="Whole word" aria-pressed={wholeWord} className={toggle} style={{ background: wholeWord ? "var(--bg-selected, rgba(0,0,0,.1))" : undefined }} onClick={() => setWholeWord((value) => !value)}>ab</button>
        <button type="button" aria-label="Regular expression" aria-pressed={regex} className={toggle} style={{ background: regex ? "var(--bg-selected, rgba(0,0,0,.1))" : undefined }} onClick={() => setRegex((value) => !value)}>.*</button>
          <span data-search-scope="" className="ml-auto text-[11px] opacity-60">in {scopeName}</span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {state.status === "searching" ? <p role="status" className="p-2 text-[12px] opacity-60">Searching…</p> : null}
        {state.status === "error" ? <p role="status" className="p-2 text-[12px] opacity-60">Search didn't finish. Try again.</p> : null}
        {result?.status === "unavailable" && result.reason === "regex_needs_ripgrep" ? <p role="status" className="p-2 text-[12px] opacity-70">Regular expressions need ripgrep on {computer.name}. Turn off .* to search the text.</p> : null}
        {result?.status === "unavailable" && result.reason === "search_failed" ? <p role="status" className="p-2 text-[12px] opacity-70">That search couldn't run. Check the pattern and try again.</p> : null}
        {result?.status === "ok" && result.total === 0 ? <p role="status" className="p-2 text-[12px] opacity-60">No results</p> : null}
        {result?.status === "ok" && result.total > 0 ? (
          <>
            <p role="status" data-search-summary="" className="px-2 py-1 text-[11px] opacity-60">
              {result.truncated ? `Showing first ${TEXT_SEARCH_MAX_MATCHES.toLocaleString("en-US")}` : `${result.total} ${result.total === 1 ? "result" : "results"} in ${result.files.length} ${result.files.length === 1 ? "file" : "files"}`}
              {result.timedOut ? " · stopped after 3 s" : ""}
            </p>
            {result.files.map((file) => {
              const open = !collapsedPaths.includes(file.path);
              const shown = file.path.startsWith(`${root}/`) ? file.path.slice(root.length + 1) : file.path;
              return (
              <div key={file.path} className="mb-1" data-psearch-group="">
                <button type="button" data-search-file="" aria-expanded={open} title={file.path}
                  className="flex w-full items-center gap-1.5 truncate px-2 py-0.5 text-left text-[12px] font-medium"
                  onClick={() => toggleGroup(file.path)}>
                  {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                  <FileText size={14} aria-hidden="true" />
                  <span data-search-file-name="" className="min-w-0 flex-1 truncate">{shown}</span>
                  <span data-search-file-count="" className="opacity-60">{file.matches.length}</span>
                </button>
                {open ? <ul>
                  {file.matches.map((match) => (
                    <li key={`${file.path}:${match.line}`}>
                      <button
                        type="button"
                        data-search-hit={`${file.path}:${match.line}`}
                        className="flex w-full items-center gap-2 rounded px-2 py-0.5 text-left hover:bg-[var(--bg-hover,rgba(0,0,0,.05))] focus-visible:bg-[var(--bg-hover,rgba(0,0,0,.05))]"
                        onClick={() => onOpenAt(file.path, match.line)}
                      >
                        <span data-search-line="" className="w-8 shrink-0 text-right text-[11px] opacity-50">{match.line}</span>
                        <Highlighted match={match} />
                      </button>
                    </li>
                  ))}
                </ul> : null}
              </div>
              );
            })}
          </>
        ) : null}
      </div>
    </section>
  );
}
