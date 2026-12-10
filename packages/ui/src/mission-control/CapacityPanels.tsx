import { useState } from "react";
import { AlertTriangle, Check, Cloud, GitBranch, Globe, HardDrive, Info, Lock, Terminal, X } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { JobComputer, JobComputerQuote, PlacementPlan, ReclaimProposal } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Checkbox } from "../Checkbox.js";
import { randomUUID } from "../random-uuid.js";
import { Pill } from "../studio/primitives/Pill.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { gb, money } from "./board-model.js";
import { useMissionAction } from "./use-mission-action.js";

const RECLAIM_ICON = { agent_process_tree: Terminal, orphaned_dev_server: Globe, stale_build_cache: HardDrive, finished_worktree: GitBranch } as const;

/** Memory pressure caught early (Figma 85.20): placements paused, reclaim provably idle things with one tap. */
export function ReclaimPanel({ client, proposal, onChanged }: { client: AgentsMissionClient; proposal: ReclaimProposal; onChanged: () => void }) {
  const action = useMissionAction();
  const [chosen, setChosen] = useState<string[]>(() => proposal.items.map((item) => item.id));
  const [choosing, setChoosing] = useState(false);
  const picked = new Set(chosen);
  const total = proposal.items.filter((item) => picked.has(item.id)).reduce((sum, item) => sum + item.bytes, 0);
  const toggle = (id: string) => setChosen((prev) => (prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id]));
  return (
    <>
      <div className="mc-callout" role="status" style={{ flexDirection: "row", alignItems: "center" }}>
        <AlertTriangle aria-hidden size={16} />
        <span className="mc-stack"><span className="mc-callout-title">Memory pressure · {proposal.computerName}</span><span>{proposal.signal} · placements paused.</span></span>
      </div>
      <div className="mc-layout">
        <section className="mc-panel" data-tone="alert" aria-label={`Reclaim on ${proposal.computerName}`} data-testid="reclaim">
          <div className="mc-panel-body">
            <div className="mc-row"><span className="mc-title">Reclaim {gb(total)} · {proposal.computerName}</span><span className="sx-spacer" /><Pill tone="needs-you">Needs you</Pill></div>
            {proposal.items.map((item) => {
              const Icon = RECLAIM_ICON[item.kind];
              return (
                <label key={item.id} className="mc-reclaim-item">
                  <Checkbox tone="studio" checked={picked.has(item.id)} disabled={!choosing} onCheckedChange={() => toggle(item.id)} aria-label={item.label} />
                  <Icon aria-hidden />
                  <span className="mc-stack"><span className="mc-title">{item.label}</span><span className="sx-meta">{gb(item.bytes)} · {item.undo}</span></span>
                </label>
              );
            })}
            <div className="sx-row-actions">
              <Button tone="studio" size="sm" disabled={action.busy !== null || chosen.length === 0}
                onClick={() => action.run("reclaim", () => client.capacity.reclaim({ proposalId: proposal.id, itemIds: chosen, baseRevision: proposal.revision }), "Couldn't reclaim. Nothing was removed.", onChanged)}>
                Reclaim {gb(total)}
              </Button>
              {choosing ? null : <Button tone="studio" variant="secondary" size="sm" onClick={() => setChoosing(true)}>Choose…</Button>}
              <Button tone="studio" variant="ghost" size="sm" disabled={action.busy !== null}
                onClick={() => action.run("dismiss", () => client.capacity.dismiss({ proposalId: proposal.id, baseRevision: proposal.revision }), "Couldn't dismiss.", onChanged)}>
                Not now
              </Button>
            </div>
            {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
          </div>
        </section>
        <aside className="mc-panel" aria-label="Never touched">
          <div className="mc-panel-body">
            <span className="mc-title">Never touched</span>
            {proposal.neverTouched.map((line) => <div key={line} className="mc-row"><Lock aria-hidden />{line}</div>)}
            <span className="sx-meta">Logged in activity with undo.</span>
          </div>
        </aside>
      </div>
    </>
  );
}

// Figma 85.19: a placed job reads green (it has room), queued orange, needs capacity red.
const PLACEMENT_TONE = { placed: "done", queued: "needs-you", needs_capacity: "failed" } as const;

function placementLabel(row: PlacementPlan["rows"][number]): string {
  if (row.state === "placed") return "Placed";
  if (row.state === "queued") return `Queued · #${row.queuePosition ?? 1}${row.eta ? ` · ${row.eta}` : ""}`;
  return "Needs capacity";
}

export interface PlacementPanelProps {
  plan: PlacementPlan;
  onReviewJobComputer: (jobLabel: string) => void;
}

/** Board › placement plan (Figma 85.19): each job to a computer with headroom, else queue or suggest capacity. */
export function PlacementPanel({ plan, onReviewJobComputer }: PlacementPanelProps) {
  const [waiting, setWaiting] = useState(false);
  const suggestion = plan.suggestion;
  return (
    <div className="mc-layout" data-testid="placement-plan">
      <section className="mc-panel" aria-label={`Placement plan ${plan.goalLabel}`}>
        <div className="mc-panel-head"><span className="mc-title">Placement plan · {plan.goalLabel}</span><span className="sx-meta">{plan.rows.length} jobs · {plan.basis}</span></div>
        {plan.rows.map((row) => (
          <div key={row.id} className="mc-panel-row">
            <span className="mc-stack" style={{ width: 200 }}><span className="mc-title">{row.label}</span><span className="sx-meta">{row.detail}</span></span>
            <span className="mc-stack" style={{ flex: 1 }}>
              <span>{row.computerName ?? "—"}</span>
              <span className="mc-row">
                <span className="sx-meter" style={{ width: 110 }} data-level={row.state === "queued" ? "warn" : row.state === "needs_capacity" ? "failed" : "ok"}>
                  <span style={{ width: `${row.loadPct ?? 100}%` }} />
                </span>
                <span className="sx-meta mc-placement-note" data-state={row.state}>{row.note}</span>
              </span>
            </span>
            <Pill tone={PLACEMENT_TONE[row.state]}>{placementLabel(row)}</Pill>
          </div>
        ))}
        <div className="mc-footer-row">Keeps {plan.reservePct}% RAM free per computer.<InfoTip label="Estimates come from past runs of the same job. Placement never fills a computer past this reserve." /></div>
      </section>
      {suggestion ? (
        <aside className="mc-panel" data-tone="info" aria-label={suggestion.title}>
          <div className="mc-panel-body">
            <span className="mc-title">{suggestion.title}</span>
            <span className="sx-meta">Compute budget: {money(suggestion.budgetLeftMinor)} / {money(suggestion.budgetMinor)} left</span>
            {suggestion.options.map((option) => (
              <div key={option.id} className="mc-option" data-recommended={option.recommended ? "true" : undefined}>
                <span className="mc-title">{option.title}</span>
                <span className="sx-meta" style={{ color: "inherit" }}>{option.detail}</span>
              </div>
            ))}
            <div className="sx-row-actions">
              <Button tone="studio" size="sm" onClick={() => onReviewJobComputer(suggestion.jobLabel)}>Review job computer…</Button>
              <Button tone="studio" variant="ghost" size="sm" onClick={() => setWaiting(true)} disabled={waiting}>{waiting ? "Waiting" : "Wait"}</Button>
              <InfoTip label="Suggestions only. Resizing is a support action; a job computer is created only after you approve its cost." />
            </div>
            <span className="sx-meta">Spending requires approval.</span>
          </div>
        </aside>
      ) : null}
    </div>
  );
}

/** A quote kept from an earlier request is never shown or approved for this one. */
function currentQuote(status: string, quote: JobComputerQuote | null, request: { goalId: string; jobLabel: string } | null): JobComputerQuote | null {
  if (status !== "ready" || !quote || !request) return null;
  return quote.goalId === request.goalId && quote.jobLabel === request.jobLabel ? quote : null;
}

export interface JobComputerDialogProps {
  client: AgentsMissionClient;
  request: { goalId: string; jobLabel: string } | null;
  onClose: () => void;
  onCreated: (job: JobComputer) => void;
}

/** Temporary job computer (Figma 85.21, 85.23 dark): size, budget, auto-shutdown and the retention contract, before creation. */
export function JobComputerDialog({ client, request, onClose, onCreated }: JobComputerDialogProps) {
  const quote = useSectionResource(
    (signal) => (request ? client.capacity.quoteJobComputer(request, { signal }) : Promise.resolve(null)),
    `quote:${request?.goalId ?? ""}:${request?.jobLabel ?? ""}`,
  );
  const action = useMissionAction();
  const data = currentQuote(quote.status, quote.data, request);
  return (
    <StudioDialog open={request !== null} onClose={onClose} title={`Job computer · ${request?.jobLabel ?? ""}`}
      footer={<>
        <span className="sx-meta">{data?.development ? `Development VM · estimated ${money(data.estimateMinor)} · no charge` : data ? `~${money(data.estimateMinor)} · ${money(data.budgetLeftMinor)} left · requires approval` : ""}</span>
        <span className="sx-spacer" />
        <Button tone="studio" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button tone="studio" size="sm" disabled={!data || action.busy !== null}
          onClick={() => data && action.run("create", () => client.capacity.createJobComputer({ quoteId: data.quoteId, clientRequestId: randomUUID() }).then(onCreated), "Couldn't confirm the job computer. Retry to check its status.")}>
          Approve and create
        </Button>
      </>}>
      <div className="mc-dialog-wide sx-body" data-testid="job-computer-dialog">
        {quote.status === "loading" && !data ? <SectionLoading slow={quote.slow} label="Loading quote" /> : null}
        {!data && quote.status === "error" ? <SectionError title="Quote unavailable" onRetry={quote.reload} /> : null}
        {data ? (
          <>
            <div className="sx-grid" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
              {[["Size", data.size], ["Region", data.region], ["Budget cap", `${money(data.budgetCapMinor)} for this job`], ["Auto-shutdown", data.autoShutdown]].map(([label, value]) => (
                <div key={label} className="mc-option"><span className="sx-meta">{label}</span><span className="mc-title">{value}</span></div>
              ))}
            </div>
            <span className="mc-title">What survives</span>
            <table className="sx-table" aria-label="What survives">
              <thead><tr><th>What</th><th>Where after</th><th>How long</th></tr></thead>
              <tbody>
                {data.retention.map((row) => (
                  <tr key={row.what}>
                    <td><span className="mc-inline">{row.kept ? <Check aria-label="kept" /> : <X aria-label="not kept" />}{row.what}</span></td>
                    <td>{row.where ?? "—"}</td>
                    <td>{row.howLong}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mc-callout" style={{ flexDirection: "row", alignItems: "center" }}>
              <Info aria-hidden size={14} />
              <span>Save yourself: {data.saveYourself}.</span>
              <span className="sx-spacer" />
              <InfoTip label="Only the rows marked kept are archived automatically. The archive is findable from the goal's page." />
            </div>
            <span className="mc-inline sx-meta"><Cloud aria-hidden />{data.development ? "The development computer expires at its shutdown time. The allocation receipt stays with the goal." : "Archived and destroyed when the jobs finish or it sits idle."}</span>
          </>
        ) : null}
        {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
      </div>
    </StudioDialog>
  );
}
