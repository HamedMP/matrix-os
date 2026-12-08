import { useMemo, useState } from "react";
import type { MemoryItem } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { ForgetMemoryDialog } from "./ForgetMemoryDialog.js";
import type { MemoryClient } from "./memory-client.js";
import { MEMORY_COPY, memoryTabLabel } from "./memory-copy.js";
import { MemoryRow } from "./MemoryRow.js";
import { MemorySuggestions } from "./MemorySuggestions.js";
import { useMemoryView, type MemoryViewTab } from "./use-memory-view.js";

const TABS: MemoryViewTab[] = ["all", "pinned", "about_you", "work"];
type MemoryView = ReturnType<typeof useMemoryView>;

function MemoryHeader({ view }: { view: MemoryView }) {
  const total = view.page?.counts.all;
  return (
    <header className="flex flex-wrap items-center gap-3 px-4 pt-4">
      <h1 id="memory-title" className="text-lg font-semibold" style={{ color: "var(--text-primary)" }}>
        What Matrix remembers about you{total === undefined ? "" : ` · ${total}`}
      </h1>
      {view.page ? (
        <div className="ml-auto">
          <Button variant="secondary" onClick={() => void view.setPaused(!view.page!.paused)}>
            {view.page.paused ? "Resume memory" : "Pause memory"}
          </Button>
        </div>
      ) : null}
    </header>
  );
}

function MemoryFilters({ view }: { view: MemoryView }) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-3">
      <div role="tablist" aria-label="Memory filters" className="flex gap-1">
        {TABS.map((tab) => (
          <button key={tab} type="button" role="tab" aria-selected={view.tab === tab} onClick={() => view.setTab(tab)}
            className="rounded-full border px-3 py-1 text-xs aria-selected:font-semibold"
            style={{ borderColor: "var(--border-default)", background: view.tab === tab ? "var(--surface-hover)" : "transparent" }}>
            {memoryTabLabel(tab, view.page?.counts ?? null)}
          </button>
        ))}
      </div>
      <Input type="search" aria-label="Search memories" placeholder="Search memories" value={view.query}
        onChange={(event) => view.setQuery(event.target.value.slice(0, 200))} maxLength={200} className="ml-auto min-w-[12rem]" />
    </div>
  );
}

function MemoryList({ view, onForget }: { view: MemoryView; onForget(item: MemoryItem): void }) {
  const items = view.page?.items ?? [];
  if (view.error) {
    return (
      <div role="alert" className="flex flex-col items-center gap-2 p-8 text-sm">
        <p>{view.error}</p>
        <Button variant="secondary" onClick={view.retry}>Retry</Button>
      </div>
    );
  }
  if (view.loading && !view.page) {
    return view.showSkeleton ? <div aria-busy="true" data-testid="memory-skeleton" className="m-4 h-24 animate-pulse rounded-lg" style={{ background: "var(--surface-hover)" }} /> : null;
  }
  if (items.length === 0) {
    const searching = view.query.trim().length > 0;
    return (
      <div className="flex flex-col items-center gap-1 p-10 text-center" data-testid="memory-empty">
        <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>{searching ? MEMORY_COPY.emptySearch : MEMORY_COPY.empty}</p>
        {searching ? null : <p className="max-w-sm text-xs" style={{ color: "var(--text-secondary)" }}>{MEMORY_COPY.emptyBody}</p>}
      </div>
    );
  }
  return (
    <>
      <ul aria-label="Memories">
        {items.map((item) => (
          <MemoryRow key={view.failedEdits[item.id] ? `${item.id}:retry${view.failedEdits[item.id]!.attempt}` : item.id} item={item}
            {...(view.conflicts[item.id] ? { conflictMine: view.conflicts[item.id]!.mine } : {})}
            {...(view.failedEdits[item.id] ? { retryDraft: view.failedEdits[item.id]!.content } : {})}
            onEdit={(row, content) => void view.edit(row, content)}
            onTogglePin={(row) => void view.togglePin(row)}
            onForget={onForget}
            onResolveConflict={(choice) => void view.resolveConflict(item.id, choice)} />
        ))}
      </ul>
      {view.page?.nextCursor ? (
        <div className="flex justify-center p-3">
          <Button variant="secondary" disabled={view.loadingMore} onClick={() => void view.loadMore()}>{MEMORY_COPY.showMore}</Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * L12.1 Memory view: "What Matrix remembers about you · N", with suggestions to keep or dismiss. Standalone until
 * WS-7's Brain Memory section hosts it. The Rabbits tab appears only once WS-6's RabbitMemoryService is present.
 */
export function MemoryPage({ client }: { client: MemoryClient }) {
  const view = useMemoryView(client);
  const [forgetting, setForgetting] = useState<MemoryItem | null>(null);
  const loadUsages = useMemo(() => (id: string) => client.usages(id), [client]);
  return (
    // ph-no-capture: remembered text, sources, the forget dialog and Undo never enter session replay.
    <section className="ph-no-capture flex h-full min-h-0 flex-col" aria-labelledby="memory-title" data-testid="memory-page">
      <MemoryHeader view={view} />
      {view.page?.paused ? <p role="status" className="mx-4 mt-2 text-sm" style={{ color: "var(--text-secondary)" }}>{MEMORY_COPY.pausedBanner}</p> : null}
      <MemoryFilters view={view} />
      {view.actionError ? <p role="alert" className="mx-4 text-sm" style={{ color: "var(--studio-tint-text-failed, var(--danger-text, var(--destructive-text, var(--text-primary))))" }}>{view.actionError}</p> : null}
      {/* Suggestions scroll with the list, so many of them never squeeze saved memories out of view. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {view.page ? <MemorySuggestions client={client} count={view.page.suggestedCount} onChanged={view.retry} /> : null}
        <MemoryList view={view} onForget={setForgetting} />
      </div>
      {view.pendingForget ? (
        <div role="status" className="m-3 flex items-center gap-3 rounded-lg border px-3 py-2 text-sm" style={{ borderColor: "var(--border-default)" }}>
          <span>Forgot “{view.pendingForget.item.content.slice(0, 40)}”</span>
          <button type="button" className="ml-auto font-medium underline" onClick={() => void view.undoForget()}>Undo</button>
        </div>
      ) : null}
      <ForgetMemoryDialog key={forgetting?.id ?? "none"} item={forgetting} loadUsages={loadUsages} onCancel={() => setForgetting(null)}
        onForget={(item, suppress) => { setForgetting(null); void view.forget(item, suppress); }} />
    </section>
  );
}
