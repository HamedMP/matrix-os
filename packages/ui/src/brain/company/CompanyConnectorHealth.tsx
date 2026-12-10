import { CircleAlert, LoaderCircle } from "lucide-react";
import { Button } from "../../Button.js";
import { Pill } from "../../studio/primitives/Pill.js";
import type { SampleConnector } from "./sample-workspace.js";
import "./connector-health.css";

interface ConnectorHealthProps {
  tools: readonly SampleConnector[];
  available: readonly string[];
  paused?: SampleConnector;
  onSelect(id: string): void;
  onReconnect(id: string): void;
  onAssign(id: string): void;
}

const itemCount = new Intl.NumberFormat("en");
const compactCount = new Intl.NumberFormat("en", { notation: "compact" });

function healthTone(status: string) {
  if (status === "Healthy") return "done";
  if (status === "Paused") return "failed";
  if (status === "Stale") return "needs-you";
  if (status.startsWith("Syncing")) return "working";
  return "idle";
}

export function CompanyConnectorHealth({ tools, available, paused, onSelect, onReconnect, onAssign }: ConnectorHealthProps) {
  return <div className="mxc-health-content">
    {paused && <div className="mxc-health-alert">
      <CircleAlert aria-hidden size={16} />
      <div><strong>{paused.name} permission sync failed 2 h ago</strong>
        <p>{paused.id === "googledrive" ? "Drive" : paused.name} paused until sync recovers.</p></div>
      <Button tone="studio" size="sm" onClick={() => onReconnect(paused.id)}>Reconnect</Button>
    </div>}
    <div className="mxc-table-wrap"><table aria-label="Connector health">
      <colgroup>{["connector", "status", "last-sync", "permissions", "items", "errors", "owner", "actions"]
        .map(column => <col key={column} className={"mxc-health-col-" + column} />)}</colgroup>
      <thead><tr>{["Connector", "Status", "Last sync", "Permissions", "Items", "Errors", "Owner"]
        .map(label => <th key={label} scope="col">{label}</th>)}<th scope="col" aria-label="Actions" /></tr></thead>
      <tbody>{tools.map(tool => {
        const status = healthTone(tool.status);
        const permission = tool.permissions === "Synced" ? "done" : status === "failed" ? "failed" : "needs-you";
        return <tr key={tool.id}>
          <th scope="row"><button type="button" onClick={() => onSelect(tool.id)}>
            <i aria-hidden className={"mxc-logo is-" + tool.id} />{tool.name}</button></th>
          <td><span className="mxc-health-status" data-status={status}>
            <span aria-hidden>{status === "working" && <LoaderCircle size={12} />}</span>{tool.status}
          </span></td>
          <td className="mxc-health-sync">{tool.freshness}</td>
          <td><Pill tone={permission}>{tool.permissions}</Pill></td>
          <td className="mxc-health-number">{tool.count >= 100_000 ? compactCount.format(tool.count).toLowerCase() : itemCount.format(tool.count)}</td>
          <td className="mxc-health-number" data-errors={tool.errors > 0}>{tool.errors}</td>
          <td>{tool.owner ?? "No owner"}</td>
          <td className="mxc-health-actions">
            {tool.status === "Paused" && <Button tone="studio" variant="outline" size="sm"
              aria-label={`Reconnect ${tool.name}`} onClick={() => onReconnect(tool.id)}>Reconnect</Button>}
            {!tool.owner && <Button tone="studio" variant="outline" size="sm"
              aria-label={`Assign an owner to ${tool.name}`} onClick={() => onAssign(tool.id)}>Assign</Button>}
          </td>
        </tr>;
      })}</tbody>
    </table></div>
    <div className="mxc-health-cards">
      <section className="mxc-card"><h2><i aria-hidden className="mxc-logo is-slack" />Slack: what is stored</h2>
        <p>Stores only DMs, @Matrix mentions, and threads. Context dropped.</p></section>
      <section className="mxc-card"><h2>Available to connect</h2>
        <ul aria-label="Available to connect">{available.map(name => <li key={name}><Pill>{name}</Pill></li>)}</ul>
      </section>
    </div>
  </div>;
}
