import { useState } from "react";
import { Check, Eye, GitBranch, GitPullRequest, Globe, ListChecks, ShieldCheck } from "lucide-react";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";
import { ChatImportSourceIcon } from "../../chat/ChatImportSource.js";
import { AgentMark } from "../../studio/primitives/AgentMark.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { tickets } from "./factory-fixtures.js";
import "./factory.css";

const stages = [
  { agent: "claude", label: "build", note: "cloud worker 3 · factory/eng-812", result: "+212 −18" },
  { agent: "codex", label: "cross-review", note: "4 comments, all resolved", result: "score 5/5" },
  { agent: "antigravity", label: "second build", note: "compared, not chosen", result: "kept as backup" },
] as const;
const checks = [
  { icon: ListChecks, label: "Tests", value: "412 passed · 0 failed" },
  { icon: Globe, label: "Live preview", value: "pr-4133.preview.matrix-os.com" },
  { icon: Eye, label: "Visual evidence", value: "3 screenshots · 1 recording" },
  { icon: ShieldCheck, label: "Review score", value: "5/5 from cross-review" },
];
const evidence = ["Screenshot 1", "Screenshot 2", "Screenshot 3", "Recording"];

export function FactoryRun({ ticketId }: { ticketId: string }) {
  const [detail, setDetail] = useState("");
  const ticket = tickets.find(row => row.id === ticketId);
  if (!ticket) return <p className="fx-padding">Run unavailable</p>;
  const verified = ticketId === "ENG-812";
  return <section className="fx-frame" aria-label="Factory run">
    <header className="fx-header"><i className="fx-mark" data-source={ticket.source} />
      <h1>{ticket.id} · {ticket.title}</h1><span>From {ticket.source}{verified ? " · assigned by Yuhan" : ""}</span>
      <Pill tone={verified ? "done" : "working"}>{verified ? "Verified" : "In progress"}</Pill>
    </header>
    {verified ? <div className="fx-split fx-run">
      <div className="fx-padding"><h2>Build and cross-review</h2>
        <ul className="fx-stages">{stages.map(stage => <li key={stage.label}>{stage.agent === "antigravity" ? <AgentMark agent={stage.agent} /> : <ChatImportSourceIcon harness={stage.agent} imported={false} size={16} />}<GitBranch size={14} />
          <strong>{stage.label}</strong><code>{stage.note}</code><small>{stage.result}</small><Check size={14} /></li>)}</ul>
        <h2>Verification gate</h2>
        <ul className="fx-checks">{checks.map(({ icon: Icon, label, value }) => <li key={label}><Icon size={16} /><strong>{label}</strong><span>{value}</span><Check size={14} /></li>)}</ul>
      </div>
      <aside className="fx-side fx-padding"><h2>Evidence</h2>
        <div className="fx-evidence">{evidence.map(name => <figure key={name}><Button tone="studio" variant="outline" aria-label={name} onClick={() => setDetail(name)} /><figcaption>{name}</figcaption></figure>)}</div>
        <p>Captured from the live preview by the verification step.</p>
        <Button tone="studio" size="md" onClick={() => setDetail("PR #4133")}><GitPullRequest />Open merge card</Button>
      </aside>
    </div> : <div className="fx-padding"><h2>Build and cross-review</h2><p>Dispatched to {ticket.worker}.</p></div>}
    <Dialog tone="studio" open={Boolean(detail)} aria-label={detail} onClose={() => setDetail("")}>
      <h2>{detail}</h2><p>{ticket.id} · {ticket.title}</p>
      <Button tone="studio" variant="outline" onClick={() => setDetail("")}>Close</Button>
    </Dialog>
  </section>;
}
