import { useCallback, useEffect, useState } from "react";
import { PLAYBOOK_CATEGORY_LABELS, type Playbook } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { StatusPill } from "../primitives/StatusPill.js";

type Item = Playbook & { done: string[]; recommended: boolean };
const itemCount = (p: Playbook) => p.steps.reduce((s, step) => s + step.checklist.length, 0);

function PlaybookDetail({ playbook, isAdmin, onToggle }: { playbook: Item; isAdmin: boolean; onToggle: (key: string, done: boolean) => void }) {
  const done = new Set(playbook.done);
  return (
    <section className="mdisc-card mdisc-idea" aria-labelledby="mdisc-playbook-title">
      <h3 id="mdisc-playbook-title">{playbook.title}</h3>
      <p className="mdisc-muted">{playbook.description}</p>
      {playbook.steps.map((step, s) => (
        <div key={step.title}>
          <h4>{s + 1}. {step.title}</h4>
          <p className="mdisc-muted">{step.description}</p>
          {step.checklist.map((item, i) => {
            const key = `${s}:${i}`;
            return (
              <label key={item} className="mdisc-row-inline">
                <input type="checkbox" checked={done.has(key)} disabled={!isAdmin} onChange={(e) => onToggle(key, e.target.checked)} />
                {item}
              </label>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/** 78.24 Playbooks: 11 guides in 5 categories, recommended by the weakest areas, with checklists that persist. */
export function PlaybooksList({ client, programmeId, isAdmin }: { client: DiscoveryClient; programmeId: string; isAdmin: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = (await client.adoption.playbooks(programmeId, signal)).items;
      if (!signal?.aborted) setItems(next);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programmeId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!items) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  const ordered = [...items].sort((a, b) => Number(b.recommended) - Number(a.recommended));
  const selected = items.find((p) => p.id === selectedId) ?? ordered[0] ?? null;

  const toggle = async (playbookId: string, key: string, done: boolean) => {
    setItems((current) => (current ?? []).map((p) => (p.id === playbookId ? { ...p, done: done ? [...p.done, key] : p.done.filter((k) => k !== key) } : p)));
    try {
      await client.adoption.setProgress(programmeId, playbookId, key, done);
      setError(null);
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
      await load();
    }
  };

  return (
    <div className="mdisc-results">
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      <div className="mdisc-row">
        <ul className="mdisc-interview-list">
          {ordered.map((p) => (
            <li key={p.id}>
              <button type="button" className="mdisc-interview-row" aria-current={p.id === selected?.id ? "true" : undefined} onClick={() => setSelectedId(p.id)}>
                <strong>{p.title}</strong>
                <span className="mdisc-muted">{PLAYBOOK_CATEGORY_LABELS[p.category]} · {p.done.length} of {itemCount(p)} done</span>
                {p.recommended ? <StatusPill tone="success">Recommended</StatusPill> : null}
              </button>
            </li>
          ))}
        </ul>
        {selected ? <PlaybookDetail playbook={selected} isAdmin={isAdmin} onToggle={(key, done) => void toggle(selected.id, key, done)} /> : <span />}
      </div>
    </div>
  );
}
