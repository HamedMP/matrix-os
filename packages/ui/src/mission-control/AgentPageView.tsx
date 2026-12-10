import { ChevronRight, Network, Terminal } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { AgentBlock, AgentPage } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalDecideContext, BlockGroup, BlockView, ChildAgentCard, groupBlocks, ResultBlock, type ApprovalDecision } from "./AgentBlocks.js";
import { MentionComposer } from "./MentionComposer.js";
import { useLiveRefresh } from "./use-live-refresh.js";

type BlockOf<K extends AgentBlock["kind"]> = Extract<AgentBlock, { kind: K }>;
const CHILD_RAIL_TEXT = { working: "working", blocked: "needs you", finished_unread: "returned", failed: "failed", done: "done" } as const;
const RESULT_RAIL_TEXT = { summary: "summary", pr: "PR", test_run: "test run", file: "file", decision: "decision", diff: "diff" } as const;

function Rail({ client, page, onOpenAgent }: { client: AgentsMissionClient; page: AgentPage; onOpenAgent: (id: string) => void }) {
  const backlinks = useSectionResource((signal) => client.backlinks.list({ lineageId: page.agent.lineageId }, { signal }), `backlinks:${page.agent.lineageId}`);
  useLiveRefresh(backlinks.reload, { intervalMs: 30_000, failing: backlinks.status === "error", busy: backlinks.status === "loading" });
  const children = page.blocks.filter((block): block is BlockOf<"child_agent"> => block.kind === "child_agent");
  const results = page.blocks.filter((block): block is BlockOf<"result"> => block.kind === "result");
  const embeds = page.blocks.filter((block): block is BlockOf<"embed"> => block.kind === "embed");
  return (
    <aside className="mc-page-rail" aria-label="Page details">
      {page.parent ? (
        <>
          <div className="mc-block-head"><span>Parent</span><span /></div>
          <button type="button" className="mc-row sx-choice" style={{ background: "none", border: 0, padding: 0 }} onClick={() => onOpenAgent(page.parent!.lineageId)}>
            {page.parent.label} · {page.parent.harness ?? "agent"}
          </button>
          <div className="mc-block-head"><span>Approvals</span><span className="mc-inline">bubble up <InfoTip label="Approvals from this agent also appear on its parent's page and in Needs you." /></span></div>
          <span className="sx-meta">Approvals sync here, parent, and Needs you.</span>
        </>
      ) : null}
      {children.length > 0 ? (
        <>
          <div className="mc-block-head"><span>Children</span><span>{children.length}</span></div>
          {children.map((child) => (
            <button key={child.id} type="button" className="mc-row sx-choice" style={{ background: "none", border: 0, padding: 0 }} onClick={() => onOpenAgent(child.child.lineageId)}>
              <span className="mc-title">{child.child.label}</span><span className="mc-row-end">{child.child.harness} · {CHILD_RAIL_TEXT[child.state]}</span>
            </button>
          ))}
        </>
      ) : null}
      {results.length + embeds.length > 0 && !page.parent ? (
        <>
          <div className="mc-block-head"><span>Results on this page</span><span>{results.length + embeds.length}</span></div>
          {results.map((result) => <span key={result.id} className="sx-meta">{result.title} ({RESULT_RAIL_TEXT[result.resultKind]})</span>)}
          {embeds.map((embed) => <span key={embed.id} className="sx-meta">{embed.snapshot.split(" · ")[0]} from {embed.target.label}</span>)}
        </>
      ) : null}
      <div className="mc-block-head"><span>Backlinks</span><span>{backlinks.data?.length ?? "—"}</span></div>
      {backlinks.data?.length === 0 ? <span className="sx-meta">Nothing links here yet</span> : null}
      {backlinks.data?.map((link) => (
        <button key={`${link.from.lineageId}:${link.blockId}`} type="button" className="mc-child" onClick={() => onOpenAgent(link.from.lineageId)}>
          <span className="mc-row"><Terminal aria-hidden size={14} /><span className="mc-title">{link.from.label}</span><span className="sx-meta">{link.kind}</span></span>
          <span className="sx-meta">{link.excerpt}</span>
        </button>
      ))}
      {!backlinks.data && backlinks.status === "error" ? <Button tone="studio" variant="ghost" size="sm" onClick={backlinks.reload}>Retry backlinks</Button> : null}
    </aside>
  );
}

/** Board first, then each ancestor agent (opened by its id), then this agent; non-agent crumbs are plain text. */
function Breadcrumbs({ crumbs, onBack, onOpenAgent }: { crumbs: AgentPage["breadcrumbs"]; onBack: () => void; onOpenAgent: (id: string) => void }) {
  return (
    <nav aria-label="Breadcrumbs" className="mc-crumbs">
      <span className="mc-inline"><Network aria-hidden size={14} /><button type="button" onClick={onBack}>Board</button></span>
      {crumbs.map((crumb, index) => {
        const current = index === crumbs.length - 1;
        let item;
        if (current) item = <span aria-current="page">{crumb.label}</span>;
        else if (crumb.harness) item = <button type="button" onClick={() => onOpenAgent(crumb.lineageId)}>{crumb.label}</button>;
        else item = <span>{crumb.label}</span>;
        return <span key={crumb.lineageId} className="mc-inline"><ChevronRight aria-hidden />{item}</span>;
      })}
    </nav>
  );
}

export interface AgentPageViewProps {
  client: AgentsMissionClient;
  lineageId: string;
  onOpenAgent: (lineageId: string) => void;
  /** Back to the Board (the first breadcrumb). */
  onBack: () => void;
  onMove: (nodeIds: string[]) => void;
}

/**
 * Agent page (Figma 85.14 coordinator, 85.15 entering a subagent, 85.16 mentions, 85.17 embeds and backlinks,
 * 85.18 dark): one recursive view; any child opens with the same blocks, rail and controls, breadcrumbs back up.
 */
export function AgentPageView({ client, lineageId, onOpenAgent, onBack, onMove }: AgentPageViewProps) {
  const page = useSectionResource((signal) => client.pages.get({ lineageId }, { signal }), `page:${lineageId}`);
  // P1: new blocks from the agent appear while the page is visible (bounded poll until the agents stream carries blocks).
  useLiveRefresh(page.reload, { failing: page.status === "error", busy: page.status === "loading" });
  const data = page.data;
  const crumbs = data?.breadcrumbs ?? [];
  return (
    <div className="mc-page st-root ph-no-capture" data-testid="agent-page">
      <div className="mc-page-main">
        <header className="mc-page-head">
          {data?.agent.harness && isAgentMarkKind(data.agent.harness) ? <AgentMark agent={data.agent.harness} /> : null}
          <Breadcrumbs crumbs={crumbs} onBack={onBack} onOpenAgent={onOpenAgent} />
          <span className="sx-spacer" />
          {data ? <span className="sx-meta">{[data.computerName, data.location].filter(Boolean).join(" · ")}</span> : null}
          {data?.catchingUp ? <span className="sx-meta" role="status">Catching up</span> : null}
          {data ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onMove([data.agent.lineageId])}>Move…</Button> : null}
        </header>
        <ApprovalDecideContext.Provider value={(approvalId: string, decision: ApprovalDecision) => client.activity.decide({ approvalId, decision })}>
        <div className="mc-page-body">
          {page.status === "loading" && !data ? <SectionLoading slow={page.slow} label="Loading agent page" /> : null}
          {!data && page.status === "error" ? <SectionError title="Agent page unavailable" onRetry={page.reload} /> : null}
          {data ? groupBlocks(data.blocks).map((entry) => {
            if (entry.kind === "single") return <BlockView key={entry.block.id} block={entry.block} onOpenAgent={onOpenAgent} />;
            if (entry.kind === "children") {
              return (
                <BlockGroup key={entry.blocks[0]!.id} label="Child agents" count={entry.blocks.length}>
                  <div className="mc-children">{entry.blocks.map((block) => <ChildAgentCard key={block.id} block={block as BlockOf<"child_agent">} onOpenAgent={onOpenAgent} />)}</div>
                </BlockGroup>
              );
            }
            return (
              <BlockGroup key={entry.blocks[0]!.id} label="Results" count={entry.blocks.length}>
                {entry.blocks.map((block) => <ResultBlock key={block.id} block={block as BlockOf<"result">} />)}
              </BlockGroup>
            );
          }) : null}
        </div>
        </ApprovalDecideContext.Provider>
        {data ? <MentionComposer client={client} lineageId={data.agent.lineageId} onSent={page.reload} /> : null}
      </div>
      {data ? <Rail client={client} page={data} onOpenAgent={onOpenAgent} /> : null}
    </div>
  );
}
