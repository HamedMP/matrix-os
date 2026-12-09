import { createContext, useContext, useState, type ReactNode } from "react";
import { Archive, Check, ChevronDown, Diamond, ExternalLink, FileText, GitPullRequest, Link2, ListChecks, Pencil, Sparkles, Terminal, X } from "lucide-react";
import type { AgentBlock } from "@matrix-os/contracts/agents-mission";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { Button } from "../Button.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { age } from "./board-model.js";

type OpenAgent = (lineageId: string) => void;
type BlockOf<K extends AgentBlock["kind"]> = Extract<AgentBlock, { kind: K }>;

export const CHILD_STATUS = { working: "working", blocked: "needs-you", finished_unread: "done", failed: "failed", done: "done" } as const;
const CHILD_STATE_TEXT = { working: "working", blocked: "Needs you", finished_unread: "finished · not picked up", failed: "failed", done: "done" } as const;
const RESULT_KIND = { summary: "Summary", pr: "Pull request", test_run: "Test run", file: "File", decision: "Decision", diff: "Diff" } as const;
/** One icon per result kind, shared by result blocks and the @-mention picker (85.16). */
export const RESULT_ICON = { summary: Sparkles, pr: GitPullRequest, test_run: ListChecks, file: FileText, decision: Check, diff: Pencil } as const;

export type ApprovalDecision = "allow_once" | "allow_session" | "deny";
/** Decides an approval from an agent page (80.4/85.14: approve a child's request in the parent). Null: read-only. */
export const ApprovalDecideContext = createContext<((approvalId: string, decision: ApprovalDecision) => Promise<unknown>) | null>(null);
const DECIDED_TEXT: Record<ApprovalDecision, string> = { allow_once: "Approved", allow_session: "Approved for this chat", deny: "Denied" };
const BLOCK_STATE_TEXT = { pending: "Needs you", approved: "Approved", denied: "Denied", expired: "Expired" } as const;

function ApprovalBlock({ block }: { block: BlockOf<"approval"> }) {
  const decide = useContext(ApprovalDecideContext);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<ApprovalDecision | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = block.state === "pending" && done === null;
  const where = block.where ? `in ${block.where.project} · ${block.where.computerName}` : null;
  const act = (decision: ApprovalDecision) => {
    if (!decide || busy) return;
    setBusy(true); setFailed(false);
    decide(block.approvalId, decision).then(
      () => { setBusy(false); setDone(decision); },
      (cause: unknown) => { console.warn("[mission-control] approval decision failed", cause instanceof Error ? cause.name : "UnknownError"); setBusy(false); setFailed(true); },
    );
  };
  return (
    <div className="mc-result mc-approval-block" role="group" aria-label={block.title} data-tone={pending ? "warn" : undefined}>
      <div className="mc-result-head">
        {pending ? <Status status="needs-you" /> : null}
        <span className="mc-title">{block.title}</span><span className="sx-spacer" />
        {done ? <Pill tone={done === "deny" ? "failed" : "done"}>{DECIDED_TEXT[done]}</Pill> : <Pill tone={pending ? "needs-you" : undefined}>{BLOCK_STATE_TEXT[block.state]}</Pill>}
      </div>
      {/* The exact command, shown whole (wrapped, never truncated) and kept out of session replay. */}
      {block.command ? <pre className="mc-approval-command ph-no-capture">{block.command}</pre> : null}
      {pending && decide ? (
        <div className="mc-approval-foot">
          <div className="sx-row-actions">
            <Button tone="studio" size="sm" disabled={busy} onClick={() => act("allow_once")}>Approve</Button>
            <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => act("allow_session")}>Approve for this chat</Button>
            <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => act("deny")}>Deny</Button>
          </div>
          {where ? <span className="mc-approval-where">{where}</span> : null}
        </div>
      ) : pending ? <span className="sx-meta">Answer it in Activity or the agent's pane.{where ? ` ${where}.` : ""}</span> : null}
      {failed ? <p role="alert" className="sx-meta">Couldn't send the answer. Try again.</p> : null}
    </div>
  );
}

function shortId(id: string): string {
  return `b-${id.slice(-4)}`;
}

/** A child-agent card (reuses `Studio/Terminal card`, 80.3): status, harness and computer, last line. */
export function ChildAgentCard({ block, onOpenAgent }: { block: BlockOf<"child_agent">; onOpenAgent: OpenAgent }) {
  return (
    <button type="button" className="mc-child" data-state={block.state} onClick={() => onOpenAgent(block.child.lineageId)}>
      <span className="mc-row">
        <Status status={CHILD_STATUS[block.state]} />
        <span className="mc-title mc-truncate">{block.child.label}</span>
        <span className="mc-row-end">{block.state === "blocked" ? <Pill tone="needs-you">Needs you</Pill> : CHILD_STATE_TEXT[block.state]}</span>
      </span>
      <span className="mc-row sx-meta">
        {block.child.harness && isAgentMarkKind(block.child.harness) ? <AgentMark agent={block.child.harness} /> : null}
        {[block.child.harness, block.computerName].filter(Boolean).join(" · ")}
      </span>
      {block.summary ? <span className="mc-child-last">{block.state === "blocked" ? "? " : block.state === "working" ? "› " : "✓ "}{block.summary}</span> : null}
    </button>
  );
}

/** Figma `Agents/Result block` `3335:220832`: summary, test run with a pass bar, or PR with review and CI. */
type TestRunFacts = NonNullable<BlockOf<"result">["testRun"]>;
type PrFacts = NonNullable<BlockOf<"result">["pr"]>;
const CI_TONE = { pass: "done", fail: "failed", running: "neutral", unknown: "neutral" } as const;
const CI_MARK = { pass: "✓", fail: "✗", running: "running", unknown: "—" } as const;

function TestRunRow({ run }: { run: TestRunFacts }) {
  const total = run.passed + run.failed;
  const facts = [`${run.passed} passed`, `${run.failed} failed`, run.durationSec === null ? null : `${run.durationSec} s`, run.runner].filter(Boolean).join(" · ");
  return (
    <span className="mc-row">
      <span className="sx-meter"><span style={{ width: `${total === 0 ? 0 : (run.passed / total) * 100}%` }} /></span>
      <span>{facts}</span>
    </span>
  );
}

function PrRow({ pr }: { pr: PrFacts }) {
  return (
    <span className="mc-row">
      <span>#{pr.number} · {pr.head} → {pr.base}</span>
      {pr.reviewScore !== null ? <Pill tone={pr.reviewScore === 5 ? "done" : "needs-you"}>Greptile {pr.reviewScore}/5</Pill> : null}
      <Pill tone={CI_TONE[pr.ci]}>CI {CI_MARK[pr.ci]}</Pill>
      <span className="sx-meta">+{pr.additions} −{pr.deletions} · {pr.files} files</span>
    </span>
  );
}

export function ResultBlock({ block }: { block: BlockOf<"result"> }) {
  const Icon = RESULT_ICON[block.resultKind];
  return (
    <article className="mc-result" aria-label={`${RESULT_KIND[block.resultKind]}: ${block.title}`}>
      <div className="mc-result-head">
        <Icon aria-hidden size={14} />
        <span className="mc-result-kind">{RESULT_KIND[block.resultKind]}</span>
        <span className="mc-title">{block.title}</span>
        <span className="mc-result-id">{shortId(block.id)}</span>
        <ExternalLink aria-hidden size={14} />
      </div>
      {block.body ? <span>{block.body}</span> : null}
      {block.testRun ? <TestRunRow run={block.testRun} /> : null}
      {block.pr ? <PrRow pr={block.pr} /> : null}
    </article>
  );
}

/** Figma `Agents/Live embed` `3335:220931`: a synced copy of another agent's result; stale or a copy once its source is gone. */
/** 85.17 live embed: "Live embed · from <agent> · updated …" with Open source; a copy keeps the dashed frame of an archived source. */
export function EmbedBlock({ block, onOpenAgent }: { block: BlockOf<"embed">; onOpenAgent: OpenAgent }) {
  const label = block.status === "live" ? "Live embed" : block.status === "stale" ? "Stale · source offline" : "Copy";
  const Icon = block.status === "copy" ? Archive : Link2;
  const when = block.status === "copy"
    ? `Archived${block.lastSeenAt ? ` · copy from ${new Date(block.lastSeenAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}`
    : `from ${block.target.label} · updated ${block.lastSeenAt ? `${age(block.lastSeenAt)} ago` : "—"}`;
  return (
    <article className="mc-embed" data-status={block.status} aria-label={`Embed from ${block.target.label}`}>
      <div className="mc-embed-head">
        <Icon aria-hidden size={14} />
        <span className="mc-embed-label">{label}</span>
        <span className="mc-embed-when">{when}</span>
        <span className="sx-spacer" />
        {/* A copy's source is archived: say so rather than promise a live source. */}
        <button type="button" className="mc-embed-open" onClick={() => onOpenAgent(block.target.lineageId)}>
          {block.status === "copy" ? "Open archived source" : "Open source"}<ExternalLink aria-hidden size={11} />
        </button>
      </div>
      <div className="mc-embed-body">
        <span className="mc-embed-source">{block.target.label}{block.blockId ? ` · ${shortId(block.blockId)}` : ""}</span>
        <span>{block.snapshot}</span>
      </div>
    </article>
  );
}

function Envelope({ block }: { block: BlockOf<"message"> }) {
  return (
    <div className="mc-envelope" role="note">
      <span className="mc-envelope-head"><Diamond aria-hidden fill="currentColor" />
        From {block.from?.label ?? "agent"} ({block.relation ?? "agent"}){block.headline ? ` · ${block.headline}` : ""}
      </span>
      <span className={block.relation === "parent" ? undefined : "mc-envelope-body"}>{block.text}</span>
    </div>
  );
}

/** One renderer per block kind; the mapped type makes a new kind a compile error until it has one. */
const BLOCK_RENDERERS: { [K in AgentBlock["kind"]]: (block: BlockOf<K>, onOpenAgent: OpenAgent) => ReactNode } = {
  message: (block) => (block.author === "envelope" ? <Envelope block={block} /> : block.author === "user" ? <p className="mc-bubble">{block.text}</p> : <p className="mc-agent-text">{block.text}</p>),
  tool_call: (block) => (
    <p className="mc-tool" data-state={block.state}>
      <Terminal aria-hidden /><b>{block.verb}</b><span className="mc-truncate">{block.summary}</span>
      <span className="mc-tool-meta">{block.meta}</span>
      <span className="mc-tool-check">{block.state === "done" ? <Check aria-label="done" size={14} /> : block.state === "failed" ? <X aria-label="failed" size={14} /> : <Status status="working" />}</span>
    </p>
  ),
  terminal_snapshot: (block) => <pre className="mc-snapshot">{block.lines.join("\n")}</pre>,
  child_agent: (block, onOpenAgent) => <ChildAgentCard block={block} onOpenAgent={onOpenAgent} />,
  result: (block) => <ResultBlock block={block} />,
  approval: (block) => <ApprovalBlock block={block} />,
  note: (block) => <p className="mc-row mc-note"><Pencil aria-hidden />Note · {block.text}</p>,
  embed: (block, onOpenAgent) => <EmbedBlock block={block} onOpenAgent={onOpenAgent} />,
  marker: (block) => <p className="mc-row sx-meta" role="separator"><Check aria-hidden />{block.text}</p>,
};

export function BlockView({ block, onOpenAgent }: { block: AgentBlock; onOpenAgent: OpenAgent }) {
  const render = BLOCK_RENDERERS[block.kind] as (value: AgentBlock, open: OpenAgent) => ReactNode;
  return <>{render(block, onOpenAgent)}</>;
}

/** Groups consecutive child-agent blocks into "Child agents · n" and result blocks into "Results · n" (85.14, 85.15). */
export function groupBlocks(blocks: readonly AgentBlock[]): Array<{ kind: "single"; block: AgentBlock } | { kind: "children" | "results"; blocks: AgentBlock[] }> {
  const out: Array<{ kind: "single"; block: AgentBlock } | { kind: "children" | "results"; blocks: AgentBlock[] }> = [];
  for (const block of blocks) {
    const group = block.kind === "child_agent" ? "children" : block.kind === "result" ? "results" : null;
    const last = out.at(-1);
    if (group && last && last.kind === group) last.blocks.push(block);
    else if (group) out.push({ kind: group, blocks: [block] });
    else out.push({ kind: "single", block });
  }
  return out;
}

export function BlockGroup({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  return (
    <section className="sx-body" aria-label={label}>
      <span className="mc-row sx-meta"><ChevronDown aria-hidden />{label} <span className="mc-tab-count">{count}</span></span>
      {children}
    </section>
  );
}
