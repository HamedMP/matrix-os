import { useState } from "react";
import { ChevronDown, Cloud, Laptop, Plug, Server, Zap } from "lucide-react";
import { Button } from "../../Button.js";
import { Menu } from "../../studio/shell/Menu.js";
import { MachineChip } from "../../studio/primitives/MachineChip.js";
import { PageTabs } from "../../studio/primitives/PageTab.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { tickets, workerKind, type TicketSource } from "./factory-fixtures.js";
import "./factory.css";

const lanes = ["Queue", "Running", "Verifying", "Ready to merge"] as const;
const sources: TicketSource[] = ["Linear", "GitHub", "Jira", "Slack"];
const workers = [
  { name: "cloud worker 1–8", icon: Cloud, status: "5 busy · 3 free", state: "working" },
  { name: "build-server", icon: Server, status: "idle · 2 slots", state: "done" },
  { name: "This computer", icon: Laptop, status: "idle · sleeps at 23:00", state: "done" },
  { name: "kiki-staging", icon: Server, status: "reconnecting", state: "needs-you" },
] as const;

export function FactoryQueue({ onOpenRun }: { onOpenRun?: (id: string) => void }) {
  const [lane, setLane] = useState("Queue");
  const [source, setSource] = useState("all");
  const [showSources, setShowSources] = useState(false);
  const [dispatched, setDispatched] = useState<readonly string[]>([]);
  const scoped = tickets.filter(ticket => source === "all" || ticket.source === source);
  const rowsFor = (id: string) => scoped.filter(ticket => id === "Queue" ? ticket.queued : (dispatched.includes(ticket.id) ? "Running" : ticket.lane) === id);
  const eligible = rowsFor("Queue").filter(ticket => ticket.lane === "Queue" && !dispatched.includes(ticket.id)).slice(0, 4);
  function dispatch(ids: string[]) {
    setDispatched(previous => [...new Set([...previous, ...ids])]);
  }
  return <section className="fx-frame" aria-label="Factory">
    <header className="fx-header"><h1>Factory</h1><span>Tickets in, verified PRs out</span>
      <Button tone="studio" variant="outline" size="sm" aria-expanded={showSources} onClick={() => setShowSources(!showSources)}><Plug />Sources</Button>
    </header>
    {showSources && <div className="fx-sources" aria-label="Connected sources">{sources.map(item => <span key={item}><i className="fx-mark" data-source={item} />{item}</span>)}</div>}
    <div className="fx-split fx-queue">
      <div className="fx-main">
        <div className="fx-toolbar"><PageTabs label="Factory queue" items={lanes.map(id => ({ id, label: id + " · " + rowsFor(id).length }))} value={lane} onChange={setLane} />
          <Menu label="Filter by source" align="end"
            trigger={<Button tone="studio" variant="outline" size="sm">Sources: {source}<ChevronDown /></Button>}
            sections={[{ id: "sources", items: ["all", ...sources].map(value => ({
              id: value, label: value, onSelect: () => setSource(value),
            })) }]} />
        </div>
        <table className="fx-tickets" aria-label={lane}><tbody>{rowsFor(lane).map(ticket => {
          const running = ticket.lane === "Running" || dispatched.includes(ticket.id);
          return <tr key={ticket.id}>
            <td><span className="fx-source-id"><i className="fx-mark" data-source={ticket.source} role="img" aria-label={ticket.source} />{ticket.id}</span></td>
            <td className="fx-ticket-title">{onOpenRun && (running || ticket.lane !== "Queue") ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpenRun(ticket.id)}>{ticket.title}</Button> : ticket.title}</td>
            <td><Pill>{ticket.kind}</Pill></td><td className="fx-dispatch">Dispatch to</td>
            <td><MachineChip name={ticket.worker === "This computer" && !running ? "This computer (idle)" : ticket.worker} kind={workerKind[ticket.worker]} connection="connected" /></td>
            <td>{running ? <Pill tone="working">Running</Pill> : ticket.lane === "Queue" ? <Button tone="studio" variant="outline" size="sm" onClick={() => dispatch([ticket.id])}>Dispatch</Button> : <Pill>{ticket.lane}</Pill>}</td>
          </tr>;
        })}</tbody></table>
        {!rowsFor(lane).length && <p className="fx-padding">No matching tickets</p>}
      </div>
      <aside className="fx-workers"><h2>Workers</h2><p>Isolated cloud workers plus idle connected machines</p>
        <ul>{workers.map(({ name, icon: Icon, status, state }) => <li key={name}><Icon size={14} /><strong>{name}</strong><i data-state={state} />{status}</li>)}</ul>
        <p>Own worktree per run · idle machines opt-in.</p>
        <Button tone="studio" size="sm" disabled={!eligible.length} onClick={() => dispatch(eligible.map(ticket => ticket.id))}><Zap />Dispatch {eligible.length} queued</Button>
      </aside>
    </div>
  </section>;
}
