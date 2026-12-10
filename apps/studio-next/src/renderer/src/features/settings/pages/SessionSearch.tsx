import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { MessageSquare } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cx, Icon, InfoTip, SearchField, Select } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { ago, openChat } from "@/features/chat/history";
import { chatApi } from "@/features/chat/store";
import { Card, Section } from "../parts";
import { CardNote } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma `3088:37386`). */
const FIGMA_RESULTS = [
  { id: "f1", title: "fix-ci · claude", line: "…made the reconnect timer injectable so the test can drive it", where: "build-server", when: "today" },
  { id: "f2", title: "review · codex", line: "…the 2s reconnect timer races the socket close on CI", where: "Main computer", when: "3d" },
  { id: "f3", title: "docs-sync · pi", line: "…documented the reconnect timer in terminal.md", where: "Main computer", when: "5d" },
];

type Range = "any" | "7d" | "30d";
const RANGE_MS: Record<Range, number> = { any: Number.POSITIVE_INFINITY, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
const DEBOUNCE_MS = 250;
const MAX_COMPUTERS = 8;

export interface SearchHit { slot: string; where: string; record: CanonicalChatRecord }

/** Pure: newest first, inside the time range. Exported for tests. */
export function rankHits(hits: readonly SearchHit[], range: Range, now: number): SearchHit[] {
  const since = now - RANGE_MS[range];
  const at = (hit: SearchHit) => Date.parse(hit.record.chat.activityAt ?? hit.record.chat.updatedAt);
  return hits.filter((hit) => at(hit) >= since).sort((a, b) => at(b) - at(a));
}

/**
 * Settings · Agent session search (Figma `3088:37386`): past sessions on every computer, asked of
 * each computer directly (`GET /api/chats/search`, titles). Click a result to resume it in a tab.
 * Indexing and retention have no route yet, so the Index card isn't drawn.
 */
export function SessionSearchPage() {
  const fixture = fixtureActive("figma");
  const client = useClient();
  const { computers } = useComputers();
  const online = useMemo(() => computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").slice(0, MAX_COMPUTERS), [computers]);
  const [text, setText] = useState(fixture ? "reconnect timer" : "");
  const [computer, setComputer] = useState("all");
  const [range, setRange] = useState<Range>("30d");
  const [state, setState] = useState<{ status: "idle" | "searching" | "done"; hits: SearchHit[]; failed: number }>({ status: "idle", hits: [], failed: 0 });

  const query = text.trim();
  const slots = (computer === "all" ? online : online.filter((entry) => entry.slot === computer)).map((entry) => `${entry.slot}\u0000${entry.label}`).join("\u0001");
  useEffect(() => {
    if (fixture || query.length < 2 || !slots) { setState({ status: "idle", hits: [], failed: 0 }); return; }
    let live = true;
    setState((previous) => ({ ...previous, status: "searching" }));
    const timer = setTimeout(() => {
      const targets = slots.split("\u0001").map((entry) => { const [slot = "", where = ""] = entry.split("\u0000"); return { slot, where }; });
      void Promise.allSettled(targets.map(async ({ slot, where }) => (await chatApi(client, slot).search(query)).items.map((record) => ({ slot, where, record }))))
        .then((results) => {
          if (!live) return;
          const hits = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
          const failed = results.filter((result) => result.status === "rejected").length;
          if (failed) console.warn("[settings] session search failed on", failed, "computer(s)");
          setState({ status: "done", hits, failed });
        });
    }, DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [client, fixture, query, slots]);

  const hits = rankHits(state.hits, range, Date.now());
  const open = (hit: SearchHit) => {
    openChat(shellContext(client), hit.slot, hit.record);
    useWorkspace.getState().setRail("studio");
  };

  return (
    <>
      <header className="flex flex-col gap-0.5">
        <h1 className="type-title m-0 text-text-primary">Agent session search</h1>
        <p className="type-small m-0 text-text-muted">Search past sessions across all computers.</p>
      </header>
      <div className="mt-5 flex flex-col gap-2.5">
        <SearchField shortcut="" placeholder="Search sessions" aria-label="Search sessions" value={text} onChange={(event) => setText(event.target.value)} className="h-9" />
        <div className="flex items-center gap-2">
          <Select label="Computers" value={computer} onChange={setComputer} options={[{ value: "all", label: "All computers" }, ...online.map((entry) => ({ value: entry.slot, label: entry.label }))]} />
          <Select<Range> label="When" value={range} onChange={setRange} options={[{ value: "30d", label: "Last 30 days" }, { value: "7d", label: "Last 7 days" }, { value: "any", label: "Any time" }]} />
          <InfoTip label="What is searched">Session titles on each computer. Each computer answers for itself; nothing is copied.</InfoTip>
        </div>
      </div>
      <Section title="Results" description={fixture ? "3 sessions" : query.length < 2 ? "Type at least two letters." : state.status === "searching" ? "Searching…" : `${hits.length} ${hits.length === 1 ? "session" : "sessions"}`} className="mt-6">
        {fixture || hits.length || state.failed ? (
          <Card label="Results" className="mt-1">
            <div className="grid h-8 grid-cols-[minmax(0,1fr)_140px_64px] items-center gap-3 border-b border-border-default px-3">
              <span className="type-caption text-text-faint">Session</span>
              <span className="type-caption text-text-faint">Where</span>
              <span className="type-caption text-text-faint">When</span>
            </div>
            {fixture ? FIGMA_RESULTS.map((hit) => <ResultRow key={hit.id} title={hit.title} line={hit.line} where={hit.where} when={hit.when} onOpen={() => undefined} />) : null}
            {!fixture ? hits.map((hit) => (
              <ResultRow
                key={`${hit.slot}:${hit.record.chat.id}`}
                title={hit.record.chat.title}
                line={null}
                where={hit.where}
                when={ago(hit.record.chat.activityAt ?? hit.record.chat.updatedAt) || "now"}
                onOpen={() => open(hit)}
              />
            )) : null}
            {!fixture && state.failed ? <CardNote>{state.failed === 1 ? "One computer didn't answer." : `${state.failed} computers didn't answer.`}</CardNote> : null}
          </Card>
        ) : null}
      </Section>
    </>
  );
}

function ResultRow({ title, line, where, when, onOpen }: { title: string; line: string | null; where: string; when: string; onOpen(): void }) {
  return (
    <button type="button" onClick={onOpen} className={cx("grid min-h-[40px] w-full grid-cols-[minmax(0,1fr)_140px_64px] items-center gap-3 border-b border-border-default px-3 py-1.5 text-left hover:bg-surface-hover")}>
      <span className="flex min-w-0 items-center gap-2">
        <Icon icon={MessageSquare} size={14} className="shrink-0 text-text-muted" />
        <span className="flex min-w-0 flex-col">
          <span className="type-body-medium truncate text-text-primary">{title}</span>
          {line ? <span className="type-caption truncate text-text-faint">{line}</span> : null}
        </span>
      </span>
      <span className="type-small truncate text-text-muted">{where}</span>
      <span className="type-small text-text-muted">{when}</span>
    </button>
  );
}
