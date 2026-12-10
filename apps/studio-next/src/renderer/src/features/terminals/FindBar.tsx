import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Icon, IconButton } from "@matrix-os/studio-ui";
import { useTerminals } from "./store";
import { paneTerminal } from "./XtermView";

/**
 * ⌘F: find in the focused pane's scrollback (xterm search). Enter / ⇧Enter step through
 * matches, Esc closes and gives the keyboard back to the terminal.
 */
export function FindBar({ tabId, paneId }: { tabId: string; paneId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);
  const terminal = paneTerminal(paneId);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, [paneId]);
  useEffect(() => {
    if (!terminal) return;
    const subscription = terminal.search.onDidChangeResults(({ resultIndex, resultCount }) => setResult({ index: resultIndex, count: resultCount }));
    return () => subscription.dispose();
  }, [terminal]);

  const decorations = () => {
    const style = getComputedStyle(document.documentElement);
    const match = style.getPropertyValue("--tint-working").trim();
    const active = style.getPropertyValue("--status-working").trim();
    return { matchBackground: match, matchOverviewRuler: active, activeMatchBackground: active, activeMatchColorOverviewRuler: active };
  };
  const find = (direction: "next" | "previous", value = query) => {
    if (!terminal) return;
    if (!value) { terminal.search.clearDecorations(); setResult(null); return; }
    const options = { incremental: direction === "next", decorations: decorations() };
    if (direction === "next") terminal.search.findNext(value, options);
    else terminal.search.findPrevious(value, options);
  };
  const close = () => {
    terminal?.search.clearDecorations();
    useTerminals.setState({ findTab: null });
    terminal?.focus();
  };

  return (
    <div role="search" aria-label="Find in terminal" className="absolute top-9 right-3 z-20 flex h-8 w-[300px] max-w-[calc(100%-24px)] items-center gap-1 rounded-lg border border-border-default bg-surface-raised pr-1 pl-2 shadow-[var(--shadow-float)] animate-fade-in">
      <Icon icon={Search} size={14} className="shrink-0 text-text-muted" />
      <input
        ref={input}
        value={query}
        aria-label="Find"
        placeholder="Find"
        onChange={(event) => { setQuery(event.target.value); find("next", event.target.value); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") { event.preventDefault(); find(event.shiftKey ? "previous" : "next"); }
          if (event.key === "Escape") { event.preventDefault(); close(); }
        }}
        className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-muted"
      />
      <span className="type-caption shrink-0 text-text-faint" aria-live="polite">
        {query && result ? (result.count ? `${result.index + 1}/${result.count}` : "No matches") : ""}
      </span>
      <IconButton icon={ChevronUp} label="Previous match" onClick={() => find("previous")} />
      <IconButton icon={ChevronDown} label="Next match" onClick={() => find("next")} />
      <IconButton icon={X} label="Close find" onClick={close} />
    </div>
  );
}
