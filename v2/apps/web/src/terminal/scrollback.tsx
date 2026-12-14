import { IconButton } from "@mos/ui/components/icon-button";
import { SearchInput } from "@mos/ui/components/search-field";
import { toast } from "@mos/ui/lib/toast";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { findText, moveCursor, showRange } from "./history";
import type { XtermHost } from "./xterm-host";

type Mode = "copy" | "find" | "reverse" | null;

export const Scrollback = ({ host }: { host: RefObject<XtermHost | null> }) => {
  const [mode, setMode] = useState<Mode>(null);
  const [query, setQuery] = useState("");
  const [miss, setMiss] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cursor = useRef(0);
  const anchor = useRef<number | null>(null);
  const lines = useRef(false);
  const reverse = useRef(false);
  const copying = useRef(false);
  const search = useRef<AbortController | null>(null);
  useEffect(() => () => search.current?.abort(), []);
  const close = () => {
    search.current?.abort();
    const term = host.current?.terminal();
    term?.clearSelection();
    term?.focus();
    anchor.current = null;
    copying.current = false;
    setMode(null);
  };
  const find = async (backward: boolean, needle = query) => {
    const term = host.current?.terminal();
    if (!term || !needle) return;
    search.current?.abort();
    const controller = new AbortController();
    search.current = controller;
    const hit = await findText(term, needle, cursor.current, backward, controller.signal);
    if (controller.signal.aborted) return;
    setMiss(hit === undefined);
    if (hit !== undefined) cursor.current = hit;
    else term.clearSelection();
  };
  useEffect(() => {
    if (mode === "find" || mode === "reverse") {
      input.current?.focus();
      input.current?.select();
    }
    if (mode === "copy") host.current?.focus();
  }, [mode, host]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const term = host.current?.terminal();
      if (!(event.target instanceof Node) || !term?.element?.contains(event.target)) return;
      if (event.isComposing || event.defaultPrevented) return;
      const opening =
        event.metaKey &&
        !event.altKey &&
        !event.ctrlKey &&
        (event.shiftKey ? event.code === "KeyY" : event.code === "KeyF");
      if (!opening && (mode !== "copy" || event.metaKey || event.altKey || event.key === "Tab")) return;
      event.preventDefault();
      event.stopPropagation();
      search.current?.abort();
      if (opening) {
        const buffer = term.buffer.active;
        copying.current = event.shiftKey;
        anchor.current = null;
        setMiss(false);
        cursor.current = event.shiftKey ? moveCursor(term, 0, "G") : (buffer.viewportY + term.rows) * term.cols;
        if (event.shiftKey) showRange(term, cursor.current, cursor.current);
        else setQuery(term.getSelection().slice(0, 80));
        setMode(event.shiftKey ? "copy" : "reverse");
        return;
      }
      const key = event.ctrlKey ? "Control+" + event.key : event.key;
      if (key === "q" || (key === "Escape" && anchor.current === null)) return close();
      if (key === "/" || key === "?") {
        anchor.current = null;
        setMiss(false);
        setMode(key === "/" ? "find" : "reverse");
        return;
      }
      if (key === "n" || key === "N") return find(key === "n" ? reverse.current : !reverse.current);
      if (key === "y" || key === "Enter") {
        if (!term.hasSelection()) return;
        // The desktop denies async clipboard access. Native copy uses xterm's selection handler.
        if (document.execCommand("copy")) close();
        else toast({ title: "Couldn’t copy selection", tone: "failed" });
        return;
      }
      if (key === "v" || key === "V" || key === " " || key === "Escape") {
        anchor.current = anchor.current === null ? cursor.current : null;
        lines.current = key === "V";
      } else cursor.current = moveCursor(term, cursor.current, key);
      const pos = cursor.current;
      const start = anchor.current ?? pos;
      if (lines.current && anchor.current !== null) {
        const first = Math.floor(Math.min(start, pos) / term.cols),
          last = Math.floor(Math.max(start, pos) / term.cols);
        showRange(term, pos, pos);
        term.selectLines(first, last);
      } else showRange(term, start, pos);
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  });
  if (!mode) return null;
  const submit = (backward: boolean) => {
    reverse.current = backward;
    void find(backward);
    if (copying.current) setMode("copy");
  };
  return (
    <div className="absolute top-1 right-2 flex max-w-full items-center gap-1 rounded-md border border-border bg-popover p-1 text-small shadow-md">
      {mode === "copy" ? (
        <span className="px-2">Copy · hjkl move · v select · / find · y copy</span>
      ) : (
        <>
          <SearchInput
            ref={input}
            label="Find in terminal"
            placeholder="Find in terminal"
            value={query}
            onValueChange={(value) => {
              search.current?.abort();
              setQuery(value);
              setMiss(false);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                if (copying.current) setMode("copy");
                else close();
              }
              if (event.key === "Enter") {
                event.preventDefault();
                submit((mode === "reverse") !== event.shiftKey);
              }
            }}
          />
          {miss ? (
            <span role="status" className="shrink-0 text-muted-foreground">
              No matches
            </span>
          ) : null}
          <IconButton
            label={mode === "reverse" ? "Previous ↵" : "Previous ⇧↵"}
            icon={<ArrowUp />}
            onClick={() => submit(true)}
          />
          <IconButton
            label={mode === "reverse" ? "Next ⇧↵" : "Next ↵"}
            icon={<ArrowDown />}
            onClick={() => submit(false)}
          />
        </>
      )}
      <IconButton label="Close Esc" icon={<X />} onClick={close} />
    </div>
  );
};
