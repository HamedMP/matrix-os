import { useState } from "react";
import { Bot, Pencil } from "lucide-react";
import { ideaConfidence, paybackMonths, type Idea } from "@matrix-os/contracts/discovery";
import { StatusPill, type PillTone } from "../primitives/StatusPill.js";
import { EvidenceChip } from "../primitives/EvidenceChip.js";

const STATUS: Record<Idea["status"], { label: string; tone: PillTone }> = {
  open: { label: "Open", tone: "info" },
  in_review: { label: "In review", tone: "warning" },
  project: { label: "Project", tone: "success" },
  declined: { label: "Declined", tone: "neutral" },
};
const CONFIDENCE = { high: "High · 2 or more measured sources", medium: "Medium · 1 measured source", low: "Low · interviews only" } as const;
const money = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 0 }));

function IdeaActions({ status, busy, onStatus, onDecline }: { status: Idea["status"]; busy: boolean; onStatus: (status: Idea["status"]) => void; onDecline: () => void }) {
  const canProject = status !== "project" && status !== "declined";
  return (
    <div className="mdisc-review-actions">
      {status === "open" ? <button type="button" className="mdisc-button" disabled={busy} onClick={() => onStatus("in_review")}>Move to review</button> : null}
      {canProject ? <button type="button" className="mdisc-button mdisc-button-dark" disabled={busy} onClick={() => onStatus("project")}>Make a project</button> : null}
      {status !== "declined" ? <button type="button" className="mdisc-link" disabled={busy} onClick={onDecline}>Decline</button> : <button type="button" className="mdisc-button" disabled={busy} onClick={() => onStatus("open")}>Reopen</button>}
      <button type="button" className="mdisc-button mdisc-push" disabled title="Rabbit, app and schedule hand-off arrive with automations"><Bot size={14} aria-hidden="true" /> Turn into automation</button>
    </div>
  );
}

function DeclineForm({ onDecline, onCancel }: { onDecline: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) onDecline(reason.trim()); }}>
      <input aria-label="Why decline?" value={reason} maxLength={300} placeholder="Out of scope this quarter" onChange={(e) => setReason(e.target.value)} />
      <button type="submit" className="mdisc-button" disabled={!reason.trim()}>Decline</button>
      <button type="button" className="mdisc-link" onClick={onCancel}>Cancel</button>
    </form>
  );
}

/** 78.20 Idea detail: problem, evidence, return, confidence, risks and the assumption to test first. */
export function IdeaDetail({ idea, isAdmin, busy, onStatus, onEdit }: { idea: Idea; isAdmin: boolean; busy: boolean; onStatus: (status: Idea["status"], reason?: string) => void; onEdit: () => void }) {
  const [declining, setDeclining] = useState(false);
  const payback = paybackMonths(idea.input);
  const evidence = (["interviews", "captures", "logs", "sops", "responses"] as const).filter((k) => idea.sources[k] > 0);
  return (
    <section className="mdisc-card mdisc-idea" aria-labelledby="mdisc-idea-title">
      <header className="mdisc-card-head">
        <h3 id="mdisc-idea-title">{idea.input.title}</h3>
        <StatusPill tone={STATUS[idea.status].tone}>{STATUS[idea.status].label}</StatusPill>
        {isAdmin ? <button type="button" className="mdisc-icon mdisc-push" aria-label="Edit idea" onClick={onEdit}><Pencil size={14} /></button> : null}
      </header>
      <p className="mdisc-muted">Found by {idea.foundBy.name}{idea.input.teams.length ? ` · ${idea.input.teams.join(", ")}` : ""}</p>
      {idea.input.problem ? <p>{idea.input.problem}</p> : null}
      <div className="mdisc-chips">
        {evidence.length ? evidence.map((k) => <EvidenceChip key={k} kind={k === "logs" ? "erp_events" : k} count={idea.sources[k]} />) : <span className="mdisc-muted">No evidence linked yet</span>}
      </div>
      <dl className="mdisc-return">
        <div><dt>Hours per week</dt><dd>{idea.input.hoursPerWeek ?? "—"}</dd></div>
        <div><dt>Value per year</dt><dd>{money(idea.input.valuePerYear)}</dd></div>
        <div><dt>Setup</dt><dd>{money(idea.input.setupCost)}</dd></div>
        <div><dt>Payback</dt><dd>{payback === null ? "—" : `${payback} months`}</dd></div>
      </dl>
      <p className="mdisc-muted mdisc-small">Estimate: no measured baseline yet.</p>
      <p><strong>Confidence:</strong> {CONFIDENCE[ideaConfidence(idea.sources)]}</p>
      {idea.input.risks.length ? <ul className="mdisc-risks">{idea.input.risks.map((r) => <li key={r.risk}>{r.risk}{r.mitigation ? <span className="mdisc-muted"> · {r.mitigation}</span> : null}</li>)}</ul> : null}
      {idea.input.assumption ? <p><strong>Test first:</strong> {idea.input.assumption}</p> : null}
      {idea.status === "declined" && idea.declineReason ? <p className="mdisc-muted">Declined: {idea.declineReason}</p> : null}
      {isAdmin ? <IdeaActions status={idea.status} busy={busy} onStatus={onStatus} onDecline={() => setDeclining(true)} /> : null}
      {declining ? <DeclineForm onDecline={(reason) => { onStatus("declined", reason); setDeclining(false); }} onCancel={() => setDeclining(false)} /> : null}
    </section>
  );
}
