import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { AgentBlock } from "@matrix-os/contracts/agents-mission";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { SectionError, SectionLoading, SectionPage } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

const CHILD_STATUS = { working: "working", blocked: "needs-you", finished_unread: "done", failed: "failed", done: "done" } as const;

type OpenAgent = (lineageId: string) => void;
type BlockOf<K extends AgentBlock["kind"]> = Extract<AgentBlock, { kind: K }>;
const TOOL_STATUS = { running: "working", failed: "failed", done: "done" } as const;

function ChildAgentBlock({ block, onOpenAgent }: { block: BlockOf<"child_agent">; onOpenAgent: OpenAgent }) {
  return (
    <button type="button" className="sx-card sx-choice" style={{ flexDirection: "row", alignItems: "center" }} onClick={() => onOpenAgent(block.child.lineageId)}>
      <Status status={CHILD_STATUS[block.state]} />
      <span>{block.child.label}</span>
      {block.summary ? <span className="sx-meta">{block.summary}</span> : null}
      {block.state === "finished_unread" ? <Pill tone="done">finished · not picked up</Pill> : null}
    </button>
  );
}

/** One renderer per block kind; the mapped type makes a new kind a compile error until it has one. */
const BLOCK_RENDERERS: { [K in AgentBlock["kind"]]: (block: BlockOf<K>, onOpenAgent: OpenAgent) => ReactNode } = {
  message: (block) => <p className="sx-card" data-author={block.author}>{block.text}</p>,
  tool_call: (block) => <p className="sx-list-row sx-meta"><Status status={TOOL_STATUS[block.state]} />{block.name} · {block.summary}</p>,
  terminal_snapshot: (block) => <pre className="sx-code">{block.lines.join("\n")}</pre>,
  child_agent: (block, onOpenAgent) => <ChildAgentBlock block={block} onOpenAgent={onOpenAgent} />,
  result: (block) => <div className="sx-card"><span className="sx-card-title">{block.title}</span><span className="sx-meta">{block.resultKind} · {block.body}</span></div>,
  approval: (block) => <div className="sx-card" data-tone={block.state === "pending" ? "warn" : undefined}><span className="sx-card-title">{block.title}</span><span className="sx-meta">{block.state}</span></div>,
  note: (block) => <p className="sx-meta">{block.text}</p>,
  embed: (block) => (
    <div className="sx-card" data-dim={block.status === "live" ? undefined : "true"}>
      <span className="sx-meta">{block.target.label} · {block.status === "copy" ? "source archived" : block.status}</span>
      <span>{block.snapshot}</span>
    </div>
  ),
  marker: (block) => <p className="sx-meta" role="separator">— {block.text} —</p>,
};

/** One block of an agent page (Figma `Agents/Result block`, `Agents/Live embed`). */
export function BlockView({ block, onOpenAgent }: { block: AgentBlock; onOpenAgent: OpenAgent }) {
  const render = BLOCK_RENDERERS[block.kind] as (value: AgentBlock, open: OpenAgent) => ReactNode;
  return <>{render(block, onOpenAgent)}</>;
}

/** Agent page (Figma 85.14, 85.15): the agent as ordered blocks, with breadcrumbs into subagents. */
export function AgentPageView({ client, lineageId, onOpenAgent, onBack }: { client: AgentsMissionClient; lineageId: string; onOpenAgent: (lineageId: string) => void; onBack: () => void }) {
  const page = useSectionResource((signal) => client.pages.get({ lineageId }, { signal }), `page:${lineageId}`);
  const crumbs = page.data?.breadcrumbs ?? [];
  return (
    <SectionPage title={page.data?.agent.label ?? lineageId} subtitle={page.data?.catchingUp ? "Catching up" : undefined} testId="agent-page"
      tabs={(
        <nav aria-label="Breadcrumbs" className="sx-list-row">
          <button type="button" className="sx-choice sx-meta" style={{ background: "none", border: 0 }} onClick={onBack}>Board</button>
          {crumbs.map((crumb) => (
            <span key={crumb.lineageId} className="sx-list-row"><ChevronRight aria-hidden size={12} /><span className="sx-meta">{crumb.label}</span></span>
          ))}
        </nav>
      )}>
      {page.status === "loading" && !page.data ? <SectionLoading slow={page.slow} label="Loading agent page" /> : null}
      {!page.data && page.status === "error" ? <SectionError title="Agent page unavailable" onRetry={page.reload} /> : null}
      {page.data ? page.data.blocks.map((block) => <BlockView key={block.id} block={block} onOpenAgent={onOpenAgent} />) : null}
    </SectionPage>
  );
}
