import { ListRow } from "@mos/ui/components/list-row";
import { SearchInput } from "@mos/ui/components/search-field";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { SheetPopover, type Anchor } from "@mos/ui/components/sheet-popover";
import { StateMark } from "@mos/ui/components/state-mark";
import { cn } from "@mos/ui/lib/utils";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState, useSyncExternalStore } from "react";

import { useChatTabs } from "../chat/tabs";
import { useTerminalFacts } from "../terminal/facts";
import { useAllWorkspaces } from "../terminal/store";
import { useWorld } from "../world";
import { finderEntries, matchesAll, statusWord, type FinderEntry, type FinderGroup } from "./finder-entries";

const listeners = new Set<() => void>();
let state: { readonly open: boolean; readonly anchor: Anchor | null } = { open: false, anchor: null };

const visibleAnchor = () =>
  [...document.querySelectorAll("[data-finder-anchor]")].find((element) =>
    element.checkVisibility({ visibilityProperty: true }),
  ) ?? null;

export const setFinderOpen = (open: boolean, anchor?: Element) => {
  state = { open, anchor: open ? (anchor ?? visibleAnchor()) : state.anchor };
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const groups: readonly { readonly value: FinderGroup; readonly label: string }[] = [
  { value: "sessions", label: "Sessions" },
  { value: "computers", label: "Computers" },
  { value: "projects", label: "Projects" },
  { value: "spaces", label: "Spaces" },
];

const tones = {
  working: "text-status-working-text",
  "needs-you": "text-status-needs-you-text",
  done: "text-status-done-text",
  failed: "text-status-failed-text",
  idle: "text-muted-foreground",
} as const;

const Row = ({ entry, active, onPick }: { entry: FinderEntry; active: boolean; onPick: () => void }) => (
  <ListRow
    role="option"
    aria-selected={active}
    tabIndex={-1}
    highlighted={active}
    icon={
      <span className="flex items-center gap-2">
        {entry.status ? <StateMark status={entry.status} /> : null}
        {entry.icon}
      </span>
    }
    label={entry.label}
    description={entry.detail}
    onClick={onPick}
    {...(entry.status && entry.status !== "idle"
      ? { meta: <span className={cn("text-small", tones[entry.status])}>{statusWord(entry.status)}</span> }
      : {})}
  />
);

const FinderList = () => {
  const world = useWorld();
  const router = useRouter();
  const facts = useTerminalFacts();
  useAllWorkspaces();
  useChatTabs();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<FinderGroup>("sessions");
  const [highlight, setHighlight] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const all = finderEntries(world, facts, router);
  const shown = all.filter(
    (entry) =>
      (query.trim() ? group === "sessions" || entry.group === group : entry.group === group) &&
      matchesAll(entry, query),
  );
  const active = Math.min(highlight, Math.max(shown.length - 1, 0));

  const pick = (entry: FinderEntry) => {
    setFinderOpen(false);
    entry.open();
  };

  return (
    <div className="flex flex-col gap-3">
      <SearchInput
        label="Search sessions"
        placeholder="Search sessions, projects, computers…"
        value={query}
        onValueChange={(next) => {
          setQuery(next);
          setHighlight(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = Math.min(
              Math.max(active + (event.key === "ArrowDown" ? 1 : -1), 0),
              Math.max(shown.length - 1, 0),
            );
            setHighlight(next);
            list.current?.children[next]?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter") {
            const entry = shown[active];
            if (entry) pick(entry);
          }
        }}
      />
      <SegmentedControl
        label="Show"
        segments={groups}
        value={group}
        onValueChange={(next) => {
          setGroup(next);
          setHighlight(0);
        }}
      />
      <div
        ref={list}
        role="listbox"
        aria-label="Results"
        className="-mx-2 flex max-h-96 min-h-24 flex-col overflow-y-auto"
      >
        {shown.length === 0 ? (
          <p className="px-2 py-6 text-center text-muted-foreground">
            {query.trim()
              ? "No matching sessions. Try a different search or filter."
              : "Nothing open yet. Press ⌘T for a terminal or ⌘N for a chat."}
          </p>
        ) : (
          shown.map((entry, index) => (
            <Row key={entry.key} entry={entry} active={index === active} onPick={() => pick(entry)} />
          ))
        )}
      </div>
    </div>
  );
};

export const Finder = () => {
  const current = useSyncExternalStore(subscribe, () => state);
  return (
    <SheetPopover
      open={current.open}
      onOpenChange={(open) => setFinderOpen(open)}
      anchor={current.anchor}
      title="Find a session"
      width="md"
    >
      {current.open ? <FinderList /> : null}
    </SheetPopover>
  );
};
