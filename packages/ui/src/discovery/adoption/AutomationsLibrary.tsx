import { useEffect, useMemo, useState } from "react";
import { Bot } from "lucide-react";
import type { AutomationPattern } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { StatusPill } from "../primitives/StatusPill.js";

type Pattern = AutomationPattern & { seenInDiscovery: number };
const LEVEL = { easy: "Low effort", medium: "Medium effort", hard: "High effort" } as const;
const BENEFIT = { low: "Low benefit", medium: "Medium benefit", high: "High benefit" } as const;

/** 78.23 Automations library: the count comes from the catalogue; "Seen in your discovery" matches shared findings. */
export function AutomationsLibrary({ client, programmeId }: { client: DiscoveryClient; programmeId: string }) {
  const [data, setData] = useState<{ total: number; items: Pattern[] } | null>(null);
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    client.catalog.automations(programmeId, controller.signal).then((next) => { if (!controller.signal.aborted) setData(next); }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [client, programmeId]);

  const categories = useMemo(() => [...new Set((data?.items ?? []).map((p) => p.category))].sort(), [data]);
  if (!data) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  const needle = query.trim().toLowerCase();
  const shown = data.items.filter((p) => (category === "all" || p.category === category) && (!needle || `${p.title} ${p.description}`.toLowerCase().includes(needle)));
  const selected = data.items.find((p) => p.id === selectedId) ?? shown[0] ?? null;
  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <h3>Automations library</h3>
        <span className="mdisc-muted">{data.total} patterns</span>
        <input className="mdisc-push" aria-label="Search patterns" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c.replace(/_/g, " ")}</option>)}
        </select>
      </header>
      <div className="mdisc-row">
        <ul className="mdisc-interview-list">
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" className="mdisc-interview-row" aria-current={p.id === selected?.id ? "true" : undefined} onClick={() => setSelectedId(p.id)}>
                <strong>{p.title}</strong>
                <span className="mdisc-muted">{p.description}</span>
                {p.seenInDiscovery ? <StatusPill tone="success">Seen in your discovery · {p.seenInDiscovery}</StatusPill> : <StatusPill tone="neutral">{LEVEL[p.difficulty]}</StatusPill>}
              </button>
            </li>
          ))}
          {!shown.length ? <li className="mdisc-muted">No pattern matches these filters.</li> : null}
        </ul>
        {selected ? (
          <section className="mdisc-card mdisc-idea" aria-labelledby="mdisc-pattern-title">
            <h3 id="mdisc-pattern-title">{selected.title}</h3>
            <p className="mdisc-muted">{LEVEL[selected.difficulty]} · {BENEFIT[selected.benefit]} · reference pattern, not a measured result</p>
            {selected.overview ? <p>{selected.overview}</p> : null}
            <h4>Typical sequence</h4>
            <ol>{selected.sequence.map((step) => <li key={step}>{step}</li>)}</ol>
            {selected.pilotChecks.length ? <><h4>Pilot checks</h4><ul>{selected.pilotChecks.map((c) => <li key={c}>{c}</li>)}</ul></> : null}
            {selected.tools.length ? <p className="mdisc-muted">Tools: {selected.tools.join(", ")}</p> : null}
            <button type="button" className="mdisc-button" disabled title="Rabbit hand-off arrives with automations"><Bot size={14} aria-hidden="true" /> Hatch a rabbit for this</button>
          </section>
        ) : <span />}
      </div>
    </div>
  );
}
