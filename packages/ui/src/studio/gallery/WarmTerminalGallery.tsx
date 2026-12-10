import { useState } from "react";
import { Check, Zap } from "lucide-react";
import { nextWarmHistory } from "../../terminal/warm-history.js";
import { PageTabs } from "../primitives/PageTab.js";
import { Pill } from "../primitives/Pill.js";

const tabs = [
  { id: "fix-ci", label: "fix-ci · claude", output: "$ bun run test -- terminal/reconnect --repeat 20\n  20 passed (41.3s)\nThe timer is injectable now; CI no longer races the socket close." },
  { id: "server", label: "dev server", output: "$ bun run dev\nReady on localhost:3000" },
  { id: "main", label: "main · shell", output: "~/matrix-os main ❯ git status\nOn branch main" },
  { id: "deploy", label: "deploy-check", output: "$ bun run deploy:preview\nPreview build ready." },
];
const tabIds = tabs.map(tab => tab.id);
const initialHistory = tabIds.slice(0, 3);

const charts = [
  { title: "Tab switch", rows: [
    { label: "Before", value: "0.8–1.2 s", width: 100, tone: "failed" },
    { label: "Warm tab", value: "< 100 ms", width: 8, tone: "done" },
    { label: "Cold tab", value: "< 300 ms", width: 25, tone: "info" },
  ] },
  { title: "Keystroke echo (31 ms network round trip)", rows: [
    { label: "Before", value: "72 ms median", width: 72, tone: "failed" },
    { label: "Gateway path", value: "≤ RTT + 10 ms", width: 41, tone: "info" },
    { label: "Direct link", value: "≤ RTT + 5 ms", width: 36, tone: "done" },
  ] },
] as const;

export function WarmTerminalGallery() {
  const [history, setHistory] = useState(initialHistory);
  const selected = tabs.find(tab => tab.id === history[0])!;
  const items = tabs.map(({ id, label }) => ({ id, label,
    badge: history.includes(id) ? <Pill tone="done">warm</Pill> : <Pill>cold</Pill>,
  }));
  return <section aria-label="Warm terminal tabs" className="st-warm-terminals">
    <PageTabs items={items} label="Terminal tabs" value={selected.id}
      onChange={id => setHistory(previous => nextWarmHistory(previous, id, tabIds))} />
    <pre role="tabpanel" aria-label={selected.label}>{selected.output}</pre>
    <section className="st-warm-terminals__note" aria-label="Terminal speed targets">
      <h3><Zap size={16} aria-hidden="true" />Interaction note · terminal speed</h3>
      <p>The three most recent terminal tabs stay attached in the background. Only the active tab receives input and resize events. A cold tab paints its last frame while it reconnects.</p>
      {charts.map(chart => <table key={chart.title}><caption>{chart.title} · targets</caption>
        <tbody>{chart.rows.map(row => <tr key={row.label}>
          <th scope="row">{row.label}</th>
          <td aria-hidden="true"><div className="st-warm-terminals__track"><span style={{ width: row.width + "%", background: `var(--studio-status-${row.tone})` }} /></div></td>
          <td>{row.value}</td>
        </tr>)}</tbody>
      </table>)}
      <ul>{["Input is authorized once per attachment", "Nagle off on relay sockets", "No scroll polling while a terminal is idle", "Idle terminals send nothing"].map(note =>
        <li key={note}><Check size={14} aria-hidden="true" />{note}</li>)}</ul>
    </section>
  </section>;
}
