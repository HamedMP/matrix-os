"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  agentPageHeader,
  agentPageRows,
  MENTION_PICKER_FOOTER,
  mentionRow,
  type AgentPageRow,
  type MobileMentionTarget,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { BackGlyph } from "../m/icons";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readAgentPage, searchMentions, sendOnPage } from "./web-mobile-reach";

const STATE_DOT: Record<Extract<AgentPageRow, { type: "child" }>["state"], string> = {
  working: "bg-success", blocked: "bg-warning", finished_unread: "bg-[var(--info)]", failed: "bg-destructive", done: "bg-muted-foreground/50",
};

function PageRow({ row, onOpenAgent }: { row: AgentPageRow; onOpenAgent: (lineageId: string) => void }) {
  switch (row.type) {
    case "envelope":
      return (
        <div className="rounded-[12px] bg-[var(--info)]/10 px-3 py-2 text-sm">
          <p className="text-xs font-medium text-[var(--info-text)]">{row.headline}</p>
          <p className="text-[var(--info-text)]">{row.text}</p>
        </div>
      );
    case "message":
      return <p className={`rounded-[12px] px-3 py-2 text-sm ${row.author === "user" ? "self-end bg-secondary" : ""}`}>{row.text}</p>;
    case "event":
      return (
        <div className="flex min-h-11 items-center justify-between text-sm">
          <span className="text-muted-foreground">{row.text}</span>
          {row.meta ? <span className={`text-xs ${row.state === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{row.meta}</span> : null}
        </div>
      );
    case "child":
      return (
        <button type="button" onClick={() => onOpenAgent(row.lineageId)} className="flex flex-col gap-1 rounded-[12px] border border-border p-3 text-left">
          <span className="flex items-center gap-2 font-semibold">
            <span aria-hidden="true" className={`size-2 rounded-full ${STATE_DOT[row.state]}`} />
            {row.label}
          </span>
          {row.detail ? <span className="text-xs text-muted-foreground">{row.detail}</span> : null}
          {row.summary ? <span className="font-mono text-xs">{row.summary}</span> : null}
        </button>
      );
    case "result":
      return (
        <div className="rounded-[12px] border border-border p-3">
          <p className="flex items-center justify-between text-sm">
            <span><span className="text-xs text-muted-foreground">{row.kind}</span> <span className="font-medium">{row.title}</span></span>
            <span className="text-xs text-muted-foreground">{row.blockId}</span>
          </p>
          <p className="mt-1 text-sm">{row.body}</p>
        </div>
      );
    case "approval":
      return <p className="rounded-[12px] bg-secondary px-3 py-2 text-sm">{`${row.title} · ${row.state}`}</p>;
    case "note":
      return <p className="text-sm text-muted-foreground">{row.text}</p>;
  }
}

/** The @word being typed at the end of the message, if any. */
function mentionQuery(text: string): string | null {
  const match = /@([\w./-]{1,80})$/.exec(text);
  return match ? match[1]! : null;
}

/**
 * M17.6 agent page on a phone `3339:224371` on Web Mobile: back to the parent,
 * the page's blocks, and a composer with the @-mention picker (M17.7 `3339:224539`).
 */
export function WebAgentPage({ home, lineageId, onBack, onOpenAgent }: {
  home: StudioComputer;
  lineageId: string;
  onBack: () => void;
  onOpenAgent: (lineageId: string) => void;
}) {
  const queryClient = useQueryClient();
  const page = useQuery({
    queryKey: ["web-mobile-agent-page", home.id, lineageId],
    queryFn: () => readAgentPage(home, lineageId),
    refetchInterval: 15_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<MobileMentionTarget[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = mentionQuery(text);
  const mentions = useQuery({
    queryKey: ["web-mobile-mentions", home.id, lineageId, query],
    queryFn: () => searchMentions(home, query ?? "", lineageId),
    enabled: query !== null,
  });

  const pick = (target: MobileMentionTarget) => {
    setText((current) => current.replace(/@[\w./-]{1,80}$/, `${mentionRow(target).insert} `));
    setRefs((current) => (current.some((ref) => ref.lineageId === target.lineageId && ref.blockId === target.blockId) ? current : [...current, target]));
  };

  const send = async () => {
    const message = text.trim();
    if (!message) return;
    setBusy(true);
    setError(null);
    try {
      await sendOnPage(home, lineageId, message, refs.filter((ref) => message.includes(`@${ref.label}`)));
      setText("");
      setRefs([]);
      void queryClient.invalidateQueries({ queryKey: ["web-mobile-agent-page", home.id, lineageId] });
    } catch (failure: unknown) {
      console.warn("[web-mobile] page send failed", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't send. Your message is still here.");
    } finally {
      setBusy(false);
    }
  };

  const header = page.data ? agentPageHeader(page.data) : null;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background" data-testid="web-agent-page">
      <header className="px-4 pt-[max(env(safe-area-inset-top),8px)]">
        <div className="relative flex min-h-11 items-center justify-center">
          <button type="button" aria-label={`Back to ${header?.back ?? "Needs you"}`} onClick={onBack} className="absolute left-0 flex min-h-11 items-center gap-1 text-sm">
            <BackGlyph className="size-5" aria-hidden />
            {header?.back ?? "Needs you"}
          </button>
          <div className="text-center">
            <h1 className="text-base font-semibold">{header?.title ?? ""}</h1>
            {header?.subtitle ? <p className="max-w-48 truncate text-xs text-muted-foreground">{header.subtitle}</p> : null}
          </div>
        </div>
        {header ? <p className="pt-2 text-xs text-muted-foreground">{header.breadcrumbs}</p> : null}
      </header>
      {/* ph-no-capture: agent pages hold commands, code and paths; never in session replay. */}
      <div className="ph-no-capture flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {page.error ? <p role="alert" className="text-sm">{page.error instanceof WebFeatureUnsupportedError ? `Update Matrix on ${home.label} to see agent pages.` : "Couldn't load this page. Pull to try again."}</p> : null}
        {page.data?.catchingUp ? <p className="text-xs text-muted-foreground">Catching up…</p> : null}
        {page.data ? agentPageRows(page.data).map((row) => <PageRow key={row.id} row={row} onOpenAgent={onOpenAgent} />) : null}
      </div>
      <div className="relative border-t border-border p-3 pb-[max(env(safe-area-inset-bottom),12px)]">
        {query !== null && mentions.data && mentions.data.length > 0 ? (
          <div role="listbox" aria-label="Mention" className="absolute inset-x-3 bottom-full mb-2 rounded-[14px] border border-border bg-background p-1 shadow-lg">
            {mentions.data.map((target) => {
              const row = mentionRow(target);
              return (
                <button key={`${target.lineageId}/${target.blockId ?? ""}`} type="button" role="option" aria-selected={false} onClick={() => pick(target)} className="flex min-h-11 w-full items-center justify-between rounded-[10px] px-2 text-left text-sm hover:bg-secondary">
                  <span className="font-mono">{row.label}</span>
                  <span className="text-xs text-muted-foreground">{row.detail}</span>
                </button>
              );
            })}
            <p className="px-2 py-1 text-xs text-muted-foreground">{MENTION_PICKER_FOOTER}</p>
          </div>
        ) : null}
        {error ? <p role="alert" className="pb-2 text-sm text-destructive">{error}</p> : null}
        <div className="flex items-end gap-2">
          <Textarea aria-label={`Message ${header?.title ?? "agent"}`} value={text} onChange={(event) => setText(event.target.value)} maxLength={8_000} placeholder="Ask anything" className="min-h-11 flex-1" />
          <Button className="min-h-11" disabled={!text.trim() || busy} onClick={() => void send()}>Send</Button>
        </div>
      </div>
    </div>
  );
}
