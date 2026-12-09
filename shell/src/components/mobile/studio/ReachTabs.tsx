"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { askOutcome, captureFiledLabel, type StoreCard, type StudioComputer, type Ws7AskResult } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { askBrain, captureToBrain, homeComputer, readRabbits, readStoreHome, searchStore, undoBrainCapture } from "./web-mobile-reach";

function Header({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
      <h1 className="text-[30px] font-semibold leading-[41px]">{title}</h1>
      {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
    </header>
  );
}

/** M6.1 on Web Mobile: rabbits from every reachable computer, with an honest empty state. */
export function RabbitsTab({ computers }: { computers: readonly StudioComputer[] }) {
  const reachable = computers.filter((computer) => computer.availability === "available");
  const queries = useQueries({
    queries: reachable.map((computer) => ({
      queryKey: ["web-mobile-rabbits", computer.id],
      queryFn: () => readRabbits(computer),
      refetchInterval: 15_000,
      retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
    })),
  });
  const rows = queries.flatMap((query) => query.data ?? []);
  const silent = reachable.filter((_, index) => queries[index]?.isError).map((computer) => computer.label);
  const loading = queries.some((query) => query.isPending);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="web-rabbits">
      <Header title="Rabbits" subtitle={loading ? undefined : `${rows.length} ${rows.length === 1 ? "rabbit" : "rabbits"}`} />
      {silent.length > 0 ? <p role="status" className="mx-4 rounded-md bg-secondary px-3 py-2 text-sm">{`Not heard from ${silent.join(", ")}.`}</p> : null}
      {!loading && rows.length === 0 && silent.length === 0 ? (
        <div data-testid="web-rabbits-empty" className="px-8 py-12 text-center">
          <p className="font-semibold">No rabbits yet</p>
          <p className="text-sm text-muted-foreground">A rabbit is an agent with a purpose that keeps working on its own. Hatch one from the desktop for now.</p>
        </div>
      ) : null}
      {rows.map((row) => (
        <div key={`${row.computerId}/${row.id}`} className="flex min-h-[72px] items-center gap-3 px-4 py-2" aria-label={`${row.name}, ${row.career}, ${row.stateWord}, ${row.where}, ${row.today}`}>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-sm font-semibold" aria-hidden>{row.name.slice(0, 1)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{row.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{`${row.career} · ${row.where}`}</span>
            <span className="block truncate text-xs text-muted-foreground">{row.today}</span>
          </span>
          <span className={`text-xs ${row.state === "needs_you" ? "text-orange-600" : "text-muted-foreground"}`}>{row.stateWord}</span>
        </div>
      ))}
    </div>
  );
}

/** M7.1 on Web Mobile: Ask (only with sources) and quick capture with Undo. */
export function BrainTab({ computers }: { computers: readonly StudioComputer[] }) {
  const home = homeComputer(computers);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Ws7AskResult | null>(null);
  const [text, setText] = useState("");
  const [filed, setFiled] = useState<{ id: string; label: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const ask = async () => {
    if (!home || !question.trim()) return;
    setNotice(null);
    try {
      setAnswer(await askBrain(home, question.trim()));
    } catch (error: unknown) {
      console.warn("[web-mobile] ask failed", error instanceof Error ? error.name : typeof error);
      setNotice(error instanceof WebFeatureUnsupportedError ? `Update Matrix on ${home.label} to ask your brain.` : "Couldn't ask your brain. Try again.");
    }
  };
  const capture = async () => {
    if (!home || !text.trim()) return;
    setNotice(null);
    try {
      const saved = await captureToBrain(home, text.trim());
      setText("");
      setFiled({ id: saved.id, label: captureFiledLabel(saved.targetPath) });
    } catch (error: unknown) {
      console.warn("[web-mobile] capture failed", error instanceof Error ? error.name : typeof error);
      setNotice("Couldn't save that. Your text is still here.");
    }
  };
  const outcome = answer ? askOutcome(answer) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-4" data-testid="web-brain">
      <Header title="Brain" subtitle={home?.label} />
      {!home ? <p className="mx-4 text-sm text-muted-foreground">Add a computer to start a brain.</p> : null}
      <div className="flex gap-2 px-4">
        <input aria-label="Ask your brain" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2_000} placeholder="Ask your brain…" className="min-h-11 flex-1 rounded-md border px-3" />
        <Button className="min-h-11" disabled={!home || !question.trim()} onClick={() => void ask()}>Ask</Button>
      </div>
      {outcome ? (
        <div className="mx-4 rounded-[14px] bg-secondary p-3" data-testid="web-brain-answer">
          <p className={outcome.kind === "answer" ? "" : "text-sm text-muted-foreground"}>{outcome.text}</p>
          {outcome.kind === "answer" ? <p className="mt-2 flex flex-wrap gap-1 text-xs">{answer?.sources.map((source) => <span key={source.n} className="rounded-full bg-background px-2 py-1">{`[${source.n}] ${source.title}`}</span>)}</p> : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-2 px-4">
        <textarea aria-label="Quick capture" value={text} onChange={(event) => setText(event.target.value)} maxLength={8_000} placeholder="Capture a thought, a todo, a person…" className="min-h-20 rounded-md border p-3" />
        <Button variant="secondary" className="min-h-11" disabled={!home || !text.trim()} onClick={() => void capture()}>Capture</Button>
      </div>
      {filed ? (
        <div role="status" className="mx-4 flex items-center justify-between rounded-md bg-secondary px-3 py-2 text-sm">
          {filed.label}
          <button type="button" className="min-h-11 px-2 font-medium" onClick={() => { const id = filed.id; setFiled(null); if (home) void undoBrainCapture(home, id); }}>Undo</button>
        </div>
      ) : null}
      {notice ? <p role="alert" className="mx-4 text-sm">{notice}</p> : null}
    </div>
  );
}

function StoreRows({ cards }: { cards: readonly StoreCard[] }) {
  return (
    <>
      {cards.map((card) => (
        <div key={card.id} className="flex min-h-16 items-center gap-3 py-2" aria-label={`${card.name}, ${card.tagline}, ${card.maker}`}>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{card.name}</span>
            <span className="line-clamp-2 block text-xs text-muted-foreground">{card.tagline}</span>
            <span className="block truncate text-xs text-muted-foreground/70">{`${card.maker} · ${card.rating}`}</span>
          </span>
          <span className="text-xs text-muted-foreground">{card.installed ? "Installed" : "Free"}</span>
        </div>
      ))}
    </>
  );
}

/** M9.1/M9.3 on Web Mobile: browse and search; installs happen in the desktop Store for now. */
export function StoreScreen({ computers, onBack }: { computers: readonly StudioComputer[]; onBack: () => void }) {
  const home = homeComputer(computers);
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const catalog = useQuery({ queryKey: ["web-mobile-store", home?.id], queryFn: () => readStoreHome(home as StudioComputer), enabled: home !== null });
  const results = useQuery({ queryKey: ["web-mobile-store-search", home?.id, submitted], queryFn: () => searchStore(home as StudioComputer, submitted), enabled: home !== null && submitted.length > 0 });
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-[max(env(safe-area-inset-top),12px)]" data-testid="web-store">
      <button type="button" onClick={onBack} className="min-h-11 self-start text-sm font-medium">Back</button>
      <h1 className="text-[30px] font-semibold leading-[41px]">Store</h1>
      <form onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()); }}>
        <input aria-label="Search the Store" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder="Search apps" className="min-h-11 w-full rounded-md border px-3" />
      </form>
      {catalog.error instanceof WebFeatureUnsupportedError ? <p className="mt-2 text-sm text-muted-foreground">{`Update Matrix on ${home?.label ?? "your computer"} to browse the Store.`}</p> : null}
      {submitted ? (
        <>
          <p className="pt-3 text-xs font-medium text-muted-foreground">{`Results for "${submitted}"`}</p>
          {results.data?.length === 0 ? <p data-testid="web-store-no-results" className="text-sm text-muted-foreground">No apps match. Ask a rabbit to build it for you.</p> : null}
          <StoreRows cards={results.data ?? []} />
        </>
      ) : catalog.data ? (
        catalog.data.sections.map((section) => (
          <section key={section.id} aria-label={section.title}>
            <h2 className="pt-3 text-xs font-medium text-muted-foreground">{section.title}</h2>
            {section.state === "error" ? <p className="text-sm text-muted-foreground">This section didn&apos;t load.</p> : null}
            <StoreRows cards={section.items} />
          </section>
        ))
      ) : null}
    </div>
  );
}
