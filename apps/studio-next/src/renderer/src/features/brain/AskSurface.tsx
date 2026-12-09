import { AppWindow, FileText } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BrainAskResult, BrainAskSource } from "@matrix-os/contracts/brain";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { useComputersStore } from "@/platform/use-computers";
import { Button, Composer, Icon, MessageUser, Overline, Pill, Spinner } from "@matrix-os/studio-ui";
import { openNote } from "./actions";
import { brainApi } from "./api";
import { askStatusLine, citationParts } from "./ask-model";
import { breadcrumb, editedAgo, localDate } from "./markdown";

interface Turn { id: number; question: string; notePath: string | null; result: BrainAskResult | null; failed: boolean }
const MAX_TURNS = 20;
let turnIds = 0;

/** Ask your brain (A5 `3160:126378`): answers only from your notes and apps, every claim cites [n], sources listed under it. */
export function AskSurface({ tab }: SurfaceProps) {
  const client = useClient();
  const computer = useComputersStore((state) => state.computers[0]?.label ?? "this computer");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const notePath = typeof tab.params.notePath === "string" ? tab.params.notePath : null;

  const ask = async (question: string, scopePath: string | null) => {
    const text = question.trim();
    if (!text || busy) return;
    const id = ++turnIds;
    setTurns((current) => [...current, { id, question: text, notePath: scopePath, result: null, failed: false }].slice(-MAX_TURNS));
    setValue("");
    setBusy(true);
    try {
      const result = await brainApi.ask(text, scopePath);
      setTurns((current) => current.map((turn) => (turn.id === id ? { ...turn, result } : turn)));
    } catch (error: unknown) {
      console.warn("[brain] ask failed", error instanceof Error ? error.message : "unknown");
      setTurns((current) => current.map((turn) => (turn.id === id ? { ...turn, failed: true } : turn)));
    } finally {
      setBusy(false);
      requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
    }
  };

  // A question handed over from Search, the home or "Ask about this note" runs once.
  const handed = useRef<number | null>(null);
  const nonce = typeof tab.params.nonce === "number" ? tab.params.nonce : null;
  const handOver = useEffectEvent((next: number) => {
    const question = typeof tab.params.question === "string" ? tab.params.question : "";
    if (next === handed.current || !question) return;
    handed.current = next;
    void ask(question, notePath);
  });
  useEffect(() => { if (nonce !== null) handOver(nonce); }, [nonce]);

  const addToToday = async (answer: string) => {
    try {
      const today = await brainApi.daily(localDate());
      await brainApi.save(today.path, `${today.content.replace(/\s*$/, "")}\n\n${answer.replace(/\[\d+\]/g, "").trim()}\n`, today.etag);
      notify({ id: "brain-add-today", tone: "success", title: "Added to today’s note", action: { label: "Open", run: () => openNote(shellContext(client), today.path) } });
    } catch (error: unknown) {
      console.warn("[brain] add to today failed", error instanceof Error ? error.message : "unknown");
      notify({ id: "brain-add-today", tone: "error", title: "Couldn’t add it to today’s note" });
    }
  };

  const last = turns.at(-1)?.result ?? null;
  return (
    <div className="flex min-h-0 flex-1 bg-surface-base">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-default pr-3 pl-5">
          <h1 className="type-body-medium text-text-primary">Ask your brain</h1>
          <span className="type-small text-text-muted">{notePath ? `About ${breadcrumb(notePath)} and its links` : "Answers only from your sources"}</span>
          <span className="min-w-0 flex-1" />
          <Pill tone="done">Private · on {computer}</Pill>
        </header>
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[720px] flex-col gap-5 px-6 pt-8 pb-6">
            {turns.length === 0 ? (
              <div className="flex flex-col gap-1 pt-16 text-center">
                <span className="type-heading text-text-primary">Ask about anything you’ve written down</span>
                <span className="type-small text-text-muted">Every answer cites the notes it came from.</span>
              </div>
            ) : null}
            {turns.map((turn) => (
              <div key={turn.id} className="flex flex-col gap-3">
                <MessageUser className="justify-start">{turn.question}</MessageUser>
                <div className="flex items-center gap-2">
                  <span className="type-caption-medium flex size-4 items-center justify-center rounded-[4px] bg-brand-accent text-brand-on-accent">M</span>
                  <span className="type-body-strong text-text-primary">Matrix</span>
                  {turn.result ? <span className="type-caption text-text-faint">{askStatusLine(turn.result)}</span> : null}
                </div>
                {!turn.result && !turn.failed ? <span className="flex items-center gap-2 text-text-muted"><Spinner size={12} /><span className="type-small">Reading your notes…</span></span> : null}
                {turn.failed ? <span className="type-chat text-text-muted">Ask didn’t answer. Try again in a moment.</span> : null}
                {turn.result ? <Answer result={turn.result} onSource={(source) => source.path && openNote(shellContext(client), source.path)} onAddToToday={(answer) => void addToToday(answer)} /> : null}
              </div>
            ))}
          </div>
        </div>
        <div className="mx-auto w-full max-w-[720px] px-6 pb-4">
          <Composer
            value={value}
            onChange={setValue}
            onSend={() => void ask(value, notePath)}
            state={busy ? "disabled" : "idle"}
            placeholder={notePath ? "Ask about this note" : "Ask your brain anything"}
            autoFocus
          />
        </div>
      </div>
      <aside aria-label="Searching" className="flex w-[260px] shrink-0 flex-col gap-2 border-l border-border-default p-3.5">
        <Overline>Searching</Overline>
        <ScopeRow icon={FileText} label="Notes" count={last?.scope.searched.note} />
        <ScopeRow icon={AppWindow} label="Apps" count={last?.scope.searched.app} />
        <span className="type-caption pt-1 text-text-muted">Every answer cites its sources. Chats, mail and files join when they’re connected.</span>
      </aside>
    </div>
  );
}

function ScopeRow({ icon, label, count }: { icon: typeof FileText; label: string; count: number | undefined }) {
  return (
    <div className="flex h-7 items-center gap-2">
      <Icon icon={icon} size={14} className="text-text-muted" />
      <span className="type-body min-w-0 flex-1 text-text-primary">{label}</span>
      {count !== undefined ? <span className="type-caption text-text-faint">{count.toLocaleString()}</span> : null}
    </div>
  );
}

function Answer({ result, onSource, onAddToToday }: { result: BrainAskResult; onSource(source: BrainAskSource): void; onAddToToday(answer: string): void }) {
  const byNumber = new Map(result.sources.map((source) => [source.n, source]));
  return (
    <div className="flex flex-col gap-3">
      {result.answer ? (
        <div className="type-chat flex flex-col gap-3 text-text-primary">
          {result.answer.split(/\n{2,}/).map((paragraph, index) => (
            <p key={index}>
              {citationParts(paragraph).map((part, at) => (part.kind === "cite" && byNumber.has(part.n)
                ? <button key={at} type="button" onClick={() => onSource(byNumber.get(part.n)!)} className="text-brand-accent hover:underline">[{part.n}]</button>
                : <span key={at}>{part.kind === "cite" ? `[${part.n}]` : part.text}</span>))}
            </p>
          ))}
        </div>
      ) : (
        <p className="type-chat text-text-muted">{STATUS_COPY[result.status]}</p>
      )}
      {result.sources.length ? (
        <>
          <Overline>Sources · {result.sources.length}</Overline>
          <div className="grid grid-cols-2 gap-2">
            {result.sources.map((source) => (
              <button key={source.n} type="button" onClick={() => onSource(source)} disabled={!source.path} className="flex items-center gap-3 rounded-lg border border-border-default bg-surface-base px-3 py-2.5 text-left hover:bg-surface-hover disabled:hover:bg-surface-base">
                <span className="type-caption-medium flex size-5 shrink-0 items-center justify-center rounded-full bg-tint-info text-tint-text-info">{source.n}</span>
                <Icon icon={source.type === "app" ? AppWindow : FileText} size={14} className="text-text-muted" />
                <span className="flex min-w-0 flex-col">
                  <span className="type-small-medium truncate text-text-primary">{source.path ? breadcrumb(source.path) : source.title}</span>
                  <span className="type-caption truncate text-text-muted">{source.type === "app" ? source.appLabel ?? "App" : "Note"} · {editedAgo(source.occurredAt)}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      ) : null}
      {result.answer ? (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => onAddToToday(result.answer!)}>Add to today’s note</Button>
          <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(result.answer!).then(() => notify({ id: "brain-copy", tone: "success", title: "Copied" }), () => notify({ id: "brain-copy", tone: "error", title: "Couldn’t copy" }))}>Copy</Button>
        </div>
      ) : null}
    </div>
  );
}

const STATUS_COPY: Record<BrainAskResult["status"], string> = {
  answered: "",
  ungrounded: "Your notes don’t say enough to answer that. Here is what came closest.",
  no_sources: "Nothing in your brain matches that yet.",
  no_route: "Ask needs an AI model. Connect one in Settings › Agents & providers.",
  timed_out: "That took too long. Try a shorter question.",
  failed: "Ask didn’t answer. Try again in a moment.",
};
