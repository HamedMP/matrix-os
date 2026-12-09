import { AppWindow, FileText, Folder, MessageSquare, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrainSearchResponse, BrainSearchResult, BrainSearchType } from "@matrix-os/contracts/brain";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { Button, ErrorBanner, FilterChip, Icon, Overline } from "@matrix-os/studio-ui";
import { openAsk, openNote } from "./actions";
import { brainApi } from "./api";
import { editedAgo } from "./markdown";
import { Highlighted } from "./NoteSurface";

const TYPE_LABEL: Record<BrainSearchType, string> = { note: "Notes", chat: "Chats", file: "Files", app: "Apps" };
const TYPE_ICON = { note: FileText, chat: MessageSquare, file: Folder, app: AppWindow } as const;
const DEBOUNCE_MS = 200;

/** Brain search (A6 `3160:126921`): one query across notes and apps, grouped, with highlighted snippets and "Ask instead". */
export function SearchSurface({ tab, active }: SurfaceProps) {
  const client = useClient();
  const initial = typeof tab.params.query === "string" ? tab.params.query : "";
  const [query, setQuery] = useState(initial);
  const [response, setResponse] = useState<BrainSearchResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<BrainSearchType | "all">("all");
  const input = useRef<HTMLInputElement>(null);

  // The sidebar's search field hands a new query to this tab.
  useEffect(() => { setQuery(initial); }, [initial]);
  useEffect(() => {
    const text = query.trim();
    if (!text) { setResponse(null); return; }
    let current = true;
    const timer = setTimeout(() => {
      brainApi.search(text).then(
        (next) => { if (current) { setResponse(next); setFailed(false); } },
        (error: unknown) => {
          console.warn("[brain] search failed", error instanceof Error ? error.message : "unknown");
          if (current) setFailed(true);
        },
      );
    }, DEBOUNCE_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [query]);
  useEffect(() => { if (active) input.current?.focus(); }, [active]);

  const total = response?.groups.reduce((sum, group) => sum + group.total, 0) ?? 0;
  const groups = response?.groups.filter((group) => filter === "all" || group.type === filter) ?? [];
  const open = (result: BrainSearchResult) => {
    if (result.type === "note" && result.path) openNote(shellContext(client), result.path);
    else if (result.type === "app" && result.appSlug) {
      // Apps open from the Apps launcher; it owns the app tab.
      shellContext(client).setRail("apps");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border-default pr-3 pl-5">
        <Icon icon={Search} size={18} className="text-text-muted" />
        <input
          ref={input}
          aria-label="Search your brain"
          value={query}
          onChange={(event) => { setQuery(event.target.value); useWorkspace.getState().updateTab(tab.id, { params: { query: event.target.value } }); }}
          placeholder="Search your brain"
          className="min-w-0 flex-1 bg-transparent text-[20px] leading-7 font-medium text-text-primary outline-none placeholder:text-text-faint"
        />
        {response ? <span className="type-small shrink-0 text-text-muted">{total} {total === 1 ? "result" : "results"} · {(response.durationMs / 1000).toFixed(1)} s</span> : null}
        <Button size="md" variant="outline" disabled={!query.trim()} onClick={() => openAsk(shellContext(client), query.trim())}>Ask instead</Button>
      </header>
      {response?.groups.length ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-default px-5 py-2.5">
          <FilterChip label={`All ${total}`} selected={filter === "all"} onClick={() => setFilter("all")} />
          {response.groups.map((group) => (
            <FilterChip key={group.type} label={`${TYPE_LABEL[group.type]} ${group.total}`} selected={filter === group.type} onClick={() => setFilter(group.type)} />
          ))}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {failed ? <div className="p-5"><ErrorBanner message="Search didn’t answer. Try again in a moment." /></div> : null}
        {response && total === 0 ? (
          <div className="flex flex-col items-center gap-1 pt-20 text-center">
            <span className="type-heading text-text-primary">Nothing matches “{response.query}”</span>
            <span className="type-small text-text-muted">Searched {Object.values(response.searched).reduce((a, b) => a + b, 0)} items.</span>
          </div>
        ) : null}
        {groups.map((group) => (
          <section key={group.type} aria-label={TYPE_LABEL[group.type]}>
            <Overline className="px-5 pt-4 pb-2">{TYPE_LABEL[group.type]}</Overline>
            {group.results.map((result) => (
              <button key={result.id} type="button" onClick={() => open(result)} className="flex w-full items-start gap-3 border-b border-border-default px-5 py-3 text-left hover:bg-surface-hover">
                <Icon icon={TYPE_ICON[result.type]} size={16} className="mt-0.5 text-text-muted" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="type-body-medium truncate text-text-primary">{result.title}</span>
                  <span className="type-small line-clamp-2 text-text-muted"><Highlighted text={result.snippet.text} highlights={result.snippet.highlights} /></span>
                </span>
                <span className="type-caption shrink-0 text-text-faint">{result.source.label} · {editedAgo(result.occurredAt)}</span>
              </button>
            ))}
          </section>
        ))}
        {response?.unavailable.length ? (
          <p className="type-caption px-5 py-3 text-text-faint">Not searched yet: {response.unavailable.map((item) => TYPE_LABEL[item.type].toLowerCase()).join(", ")}.</p>
        ) : null}
      </div>
    </div>
  );
}
