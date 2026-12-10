import { useState } from "react";
import { Button } from "../../Button.js";

const endpoint = "https://matrix.example/mcp/org/northwind";
const examples = [
  ["Claude Code", "terminal", `claude mcp add --transport http northwind-brain ${endpoint} --header 'Authorization: Bearer <token>'`],
  ["Codex", "~/.codex/config.toml", `[mcp_servers.northwind-brain]\nurl = "${endpoint}"\nbearer_token_env_var = "MATRIX_BRAIN_TOKEN"`],
  ["Cursor", ".cursor/mcp.json", JSON.stringify({ mcpServers: { northwind: { url: endpoint, headers: { Authorization: "Bearer ${env:MATRIX_BRAIN_TOKEN}" } } } }, null, 2)],
] as const;
const sampleTokens = [
  { name: "Jordan’s laptop · Claude Code", scope: "Everything Jordan can open", expires: "In 84 days", used: "2 min ago" },
  { name: "Review rabbit · Codex", scope: "GitHub, Linear · read", expires: "In 23 days", used: "1 h ago" },
  { name: "Support macros · Cursor", scope: "Notion · Support space only", expires: "In 6 days", used: "Yesterday" },
];
export function CompanySampleEndpoint() {
  const [tokens, setTokens] = useState(sampleTokens);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setStatus("Copied sample configuration."); }
    catch (error: unknown) {
      console.debug("[brain] sample clipboard unavailable:", error instanceof Error ? error.name : typeof error);
      setStatus("Select the example text to copy it.");
    }
  };
  return <div className="mxc-content mxc-endpoint"><section className="mxc-card"><h3>Endpoint</h3><div className="mxc-code"><code>{endpoint}</code><Button tone="studio" size="sm" onClick={() => void copy(endpoint)}>Copy</Button></div>
    <small>Tools: search, ask, fetch_source · runs as token owner.</small></section>
    <h2>Add it to your agent</h2><div className="mxc-examples">{examples.map(([label, hint, example]) => <section key={label} className="mxc-card">
      <header><strong>{label}</strong> <small>{hint}</small><Button tone="studio" size="sm" aria-label={"Copy " + label + " example"} onClick={() => void copy(example)}>Copy</Button></header><pre>{example}</pre>
    </section>)}</div><header><h2>Scoped tokens</h2><Button tone="studio" size="sm" onClick={() => setEditing(true)}>New sample token</Button></header>
    {editing && <form className="mxc-card" onSubmit={event => { event.preventDefault(); const label = name.trim(); if (!label || tokens.some(token => token.name === label)) return;
      setTokens(rows => [...rows, { name: label, scope: "Notion · Support space only", expires: "In 7 days", used: "Never" }]); setName(""); setStatus("Sample token added."); setEditing(false); }}>
      <label>Token name <input value={name} onChange={event => setName(event.target.value)} maxLength={80} required /></label><p>Read-only · Notion Support · 7 days</p>
      <Button tone="studio" size="sm" type="submit" disabled={!name.trim() || tokens.some(token => token.name === name.trim())}>Add to sample</Button>
      <Button tone="studio" size="sm" type="button" onClick={() => setEditing(false)}>Cancel</Button></form>}
    <div className="mxc-table-wrap"><table><thead><tr>{["Name", "Scope", "Expires", "Last used", ""].map(k => <th key={k}>{k}</th>)}</tr></thead>
      <tbody>{tokens.map(token => <tr key={token.name}><th scope="row">{token.name}</th><td>{token.scope}</td><td>{token.expires}</td><td>{token.used}</td>
        <td><Button tone="studio" size="sm" aria-label={"Revoke sample token " + token.name} onClick={() => {setTokens(rows => rows.filter(row => row.name !== token.name)); setStatus("Sample token revoked.");}}>Revoke</Button></td></tr>)}</tbody></table></div>
    {status && <p role="status">{status}</p>}
  </div>;
}
