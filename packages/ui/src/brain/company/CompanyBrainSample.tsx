import { useState } from "react";
import { Button } from "../../Button.js";
import { StudioDialog } from "../../studio/shell/StudioDialog.js";
import { CompanySampleAsk } from "./CompanySampleAsk.js";
import { CompanySampleEndpoint } from "./CompanySampleEndpoint.js";
import { pageNames, sampleConnectors, type CompanyPage, type SampleConnector } from "./sample-workspace.js";
import "./company.css";

type ConnectorDialog = { kind: "add" } | { kind: "details"; id: string };

const available = ["Jira", "Figma", "Sentry", "Stripe", "Microsoft Teams", "Confluence"];
const count = new Intl.NumberFormat("en");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
export function CompanyBrainSample({ page, onOpen }: { page: CompanyPage; onOpen(page: CompanyPage): void }) {
  const [tools, setTools] = useState(sampleConnectors);
  const [dialog, setDialog] = useState<ConnectorDialog | null>(null);
  const [notice, setNotice] = useState("");
  const [question, setQuestion] = useState("");
  const [faqNudged, setFaqNudged] = useState(false);
  const health = page === "company-health";
  const home = page === "company-home";
  const connected = tools.filter(tool => tool.status !== "Not reading");
  const hasPending = connected.length < tools.length;
  const unowned = connected.filter(tool => !tool.owner);
  const paused = connected.find(tool => tool.status === "Paused");
  function reconnect(id: string) {
    setTools(rows => rows.map(tool => tool.id === id ? { ...tool, status: "Healthy", permissions: "Synced", errors: 0, freshness: "Just now" } : tool));
    setNotice("Sample connection restored.");
  }
  function assign(id: string) {
    setTools(rows => rows.map(tool => tool.id === id ? { ...tool, owner: "Jordan Lee" } : tool));
    setNotice("Jordan Lee now owns this sample connection.");
  }
  const openAsk = (value: string) => { setQuestion(value); onOpen("company-ask"); };
  const current = dialog?.kind === "details" ? tools.find(tool => tool.id === dialog.id) : undefined;
  const adding = dialog?.kind === "add";
  const closeDialog = () => setDialog(null);
  function addConnector(name: string) {
    const tool: SampleConnector = { id: name.toLowerCase(), name, reads: "Awaiting consent", count: 0, freshness: "Never", status: "Not reading", permissions: "Awaiting consent", errors: 0, owner: null };
    setTools(rows => [...rows, tool]);
    closeDialog();
    setNotice(`${name} added to the sample workspace. Awaiting consent.`);
  }
  return <section className="mxc ph-no-capture" aria-label="Company Brain sample">
    <header className="mxc-top"><h1>{pageNames[page]}</h1><span>Northwind Labs · Sample workspace</span>
      <div>{(home || health || page === "company-sources") && <>
        {health && <Button tone="studio" size="sm" onClick={() => setNotice(paused ? paused.name + " needs to reconnect." : "All sample permission checks passed.")}>Run health check</Button>}
        <Button tone="studio" size="sm" variant="secondary" onClick={() => setDialog({ kind: "add" })}>{health ? "Add connector" : "Connect a tool"}</Button>
        {home && <Button tone="studio" size="sm" variant="primary" onClick={() => openAsk("")}>Ask</Button>}
      </>}{page === "company-ask" && <span className="mxc-pill">Only sources Jordan can open</span>}{page === "company-endpoint" && <span className="mxc-pill mxc-info">Read-only</span>}</div>
    </header>
    {notice && <p className="mxc-notice" role="status">{notice} <button type="button" onClick={() => setNotice("")}>Dismiss</button></p>}
    {page === "company-ask" ? <CompanySampleAsk key={question} initialQuestion={question} /> :
      page === "company-endpoint" ? <CompanySampleEndpoint /> :
      <div className={home ? "mxc-body mxc-body--home" : "mxc-body"}><div className="mxc-content">
        {home && <div className="mxc-metrics">{[
          ["Tools connected", connected.length, unowned.length === 1 ? "1 needs an owner" : unowned.length + " need an owner"],
          ["Items indexed", compact.format(connected.reduce((n, tool) => n + tool.count, 0)), "+12k today"],
          ["Fresh (under 1 h)", Math.round(100 * connected.filter(t => t.freshness === "Live" || t.freshness === "Just now" || t.freshness.endsWith("min ago")).length / connected.length) + "%", connected.filter(t => t.status === "Stale").length + " stale"],
          ["Questions this week", "842", "71% answered with sources"],
        ].map(([label, value, detail]) => <section key={label} className="mxc-card"><span>{label}</span><strong>{value}</strong>
            <small className={(label === "Tools connected" && unowned.length > 0) || label === "Fresh (under 1 h)" ? "mxc-pill mxc-warn" : undefined}>{detail}</small></section>)}</div>}
        {health && paused && <div className="mxc-alert"><div><strong>{paused.name} permission sync failed 2 h ago</strong><small>Reading is paused until permissions sync.</small></div>
          <Button tone="studio" size="sm" onClick={() => reconnect(paused.id)}>Reconnect</Button></div>}
        {!health && <h2>{hasPending ? "Tools and pending connections" : "Connected tools"}</h2>}
        <div className="mxc-table-wrap"><table><thead><tr>{(health
          ? ["Connector","Status","Last sync","Permissions","Items","Errors","Owner",""]
          : ["Tool","What Matrix reads","Items","Freshness","Owner"]).map((label, index) => <th key={index}>{label}</th>)}</tr></thead>
          <tbody>{tools.map(tool => <tr key={tool.id}>
            <th scope="row"><button type="button" onClick={() => setDialog({ kind: "details", id: tool.id })}><i className={"mxc-logo is-" + tool.id} />{tool.name}</button></th>
            {health ? <><td>{tool.status}</td><td>{tool.freshness}</td><td><span className={tool.permissions === "Synced" ? "mxc-pill" : "mxc-pill mxc-warn"}>{tool.permissions}</span></td>
              <td>{count.format(tool.count)}</td><td>{tool.errors}</td><td>{tool.owner ?? "No owner"}</td><td>
                {tool.status === "Paused" && <Button tone="studio" size="sm" onClick={() => reconnect(tool.id)}>Reconnect</Button>}
                {!tool.owner && tool.status !== "Not reading" && <Button tone="studio" size="sm" onClick={() => assign(tool.id)}>Assign</Button>}</td></> :
              <><td>{tool.reads}</td><td>{tool.count >= 100_000 ? compact.format(tool.count) : count.format(tool.count)}</td>
                <td><span className={"mxc-pill " + (tool.status === "Stale" ? "mxc-warn" : tool.freshness === "Live" ? "" : "mxc-neutral")}>{tool.freshness}</span></td>
                <td><span className="mxc-owner-initials" aria-hidden="true">{tool.owner?.split(" ").map(part => part[0]).join("") ?? "?"}</span>{tool.owner ?? "No owner"}</td></>}
          </tr>)}</tbody></table></div>
        {health && <div className="mxc-two"><section className="mxc-card"><h2>Slack: what is stored</h2><p>Only DMs, @Matrix mentions and threads. Extra context is dropped.</p></section>
          <section className="mxc-card"><h2>Available to connect</h2><p>{available.filter(name => !tools.some(t => t.name === name)).join(" · ")}</p></section></div>}
      </div>{home && <aside className="mxc-side"><h3>Most asked this week</h3>
        {["How do I request a refund for a customer?", "Where is the Q1 roadmap?", "Who owns the pricing page?"].map(q => <button key={q} onClick={() => openAsk(q)}>{q}</button>)}
        <h3>Needs an owner</h3>{unowned.map(tool => <section className="mxc-card mxc-owner-warning" key={tool.id}><p>{tool.name} has no owner</p>
          {tool.status === "Stale" && <p>CRM stale · assign an owner.</p>}<Button tone="studio" size="sm" variant="secondary" onClick={() => assign(tool.id)}>Assign owner</Button></section>)}
        <section className="mxc-card" aria-label="Pricing FAQ"><p>“Pricing FAQ” is 41 days old</p><small>Owner · Theo Ruiz · asked about 18 times this week</small>
          <Button tone="studio" size="sm" variant="secondary" disabled={faqNudged} onClick={() => { setFaqNudged(true); setNotice("Sample nudge recorded for Theo Ruiz."); }}>{faqNudged ? "Nudged" : "Nudge owner"}</Button></section>
      </aside>}</div>}
    <StudioDialog open={adding || Boolean(current)} onClose={closeDialog}
      title={current ? `${current.name} source details` : "Add a sample connector"}
      footer={<Button tone="studio" onClick={closeDialog}>Close</Button>}>
      {current && <><p>{current.reads}</p><p>Owner · {current.owner ?? "Unassigned"}</p></>}
      {adding && <div className="mxc-connector-options">
        {available.filter(name => !tools.some(tool => tool.name === name)).map(name => (
          <Button tone="studio" key={name} onClick={() => addConnector(name)}>{name}</Button>
        ))}
      </div>}
    </StudioDialog>
  </section>;
}
