import { useEffect, useState, type FormEvent } from "react";
import { RABBIT_RELATIONSHIP_KINDS, type RabbitRelationship, type RabbitRelationshipKind, type RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { LoadError } from "../LoadError.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";
import { RabbitSelect } from "../RabbitSelect.js";

const KIND_LABEL: Record<RabbitRelationshipKind, string> = { works_with: "Works with", hands_off_to: "Hands off to", reviews: "Reviews", reports_to: "Reports to" };
const KIND_DASH: Record<RabbitRelationshipKind, string | undefined> = { works_with: undefined, hands_off_to: "6 3", reviews: "2 3", reports_to: "10 3 2 3" };
const SIZE = 420;

/** R.8 Relationships: rabbits on a ring, edges by kind; hand-off and reports-to cycles are refused by the server. */
const KIND_OPTIONS = RABBIT_RELATIONSHIP_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] }));

export function RelationshipsGraph({ client, rabbits, onBack }: { client: RabbitsClient; rabbits: readonly RabbitSummary[]; onBack: () => void }) {
  const [edges, setEdges] = useState<RabbitRelationship[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [form, setForm] = useState<{ from: string; to: string; kind: RabbitRelationshipKind }>({ from: "", to: "", kind: "hands_off_to" });
  useEffect(() => {
    let cancelled = false;
    client.relationships.list().then(
      (list) => { if (!cancelled) setEdges(list); },
      (failure: unknown) => {
        console.warn("[rabbits] relationships unavailable", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
        if (!cancelled) setError("Relationships couldn't load.");
      },
    );
    return () => { cancelled = true; };
  }, [client, generation]);

  const positions = new Map(rabbits.map((rabbit, index) => {
    const angle = (2 * Math.PI * index) / Math.max(1, rabbits.length) - Math.PI / 2;
    return [rabbit.rabbitId, { x: SIZE / 2 + Math.cos(angle) * (SIZE / 2 - 40), y: SIZE / 2 + Math.sin(angle) * (SIZE / 2 - 40) }];
  }));
  const names = new Map(rabbits.map((rabbit) => [rabbit.rabbitId, rabbit.name]));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.from || !form.to || form.from === form.to) return;
    try {
      await client.relationships.add({ fromRabbitId: form.from, toRabbitId: form.to, kind: form.kind });
      setError(null);
      setGeneration((value) => value + 1);
    } catch (failure: unknown) {
      const code = failure instanceof RabbitsClientError ? failure.code : "unavailable";
      setError(code === "conflict" ? `That would make a loop: ${KIND_LABEL[form.kind].toLowerCase()} can't go in a circle.` : "That link didn't save.");
    }
  };
  const remove = async (edge: RabbitRelationship) => {
    try {
      await client.relationships.remove(edge.relationshipId);
      setGeneration((value) => value + 1);
    } catch (failure: unknown) {
      console.warn("[rabbits] relationship remove failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      setError("That link wasn't removed.");
    }
  };
  const rabbitEdges = (edges ?? []).filter((edge) => edge.from.kind === "rabbit" && edge.to.kind === "rabbit");
  const rabbitOptions = rabbits.map((rabbit) => ({ value: rabbit.rabbitId, label: rabbit.name }));
  return (
    <div className="matrix-rabbit-relationships">
      <header className="matrix-rabbits-header">
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back</button>
        <h1>Relationships</h1>
        <span className="matrix-rabbits-count">{rabbitEdges.length} {rabbitEdges.length === 1 ? "link" : "links"}</span>
      </header>
      {error && edges === null ? <LoadError message={error} onRetry={() => { setError(null); setGeneration((value) => value + 1); }} />
        : error ? <div className="matrix-rabbits-stale" role="alert">{error}</div> : null}
      <div className="matrix-rabbit-graph" style={{ width: SIZE, height: SIZE }}>
        <svg width={SIZE} height={SIZE} aria-hidden="true">
          <defs><marker id="matrix-rabbit-arrow" viewBox="0 0 10 10" refX="22" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="currentColor" /></marker></defs>
          {rabbitEdges.map((edge) => {
            const from = positions.get(edge.from.ref);
            const to = positions.get(edge.to.ref);
            if (!from || !to) return null;
            return <line key={edge.relationshipId} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="currentColor" strokeWidth={1.5}
              strokeDasharray={KIND_DASH[edge.kind]} markerEnd={edge.kind === "works_with" ? undefined : "url(#matrix-rabbit-arrow)"} />;
          })}
        </svg>
        {rabbits.map((rabbit) => {
          const point = positions.get(rabbit.rabbitId)!;
          return <span key={rabbit.rabbitId} className="matrix-rabbit-graph-node" style={{ left: point.x - 30, top: point.y - 18 }}>
            <RabbitAvatar look={rabbit.look} size={24} />{rabbit.name}</span>;
        })}
      </div>
      <ul className="matrix-rabbit-graph-legend" aria-label="Edge kinds">
        {RABBIT_RELATIONSHIP_KINDS.map((kind) => <li key={kind}><svg width="28" height="6" aria-hidden="true"><line x1="0" y1="3" x2="28" y2="3" stroke="currentColor" strokeWidth="1.5" strokeDasharray={KIND_DASH[kind]} /></svg>{KIND_LABEL[kind]}</li>)}
      </ul>
      <form className="matrix-hatch-options" onSubmit={(event) => void submit(event)} aria-label="Add a link">
        <RabbitSelect label="From" placeholder="From…" value={form.from} options={rabbitOptions} onChange={(from) => setForm({ ...form, from })} />
        <RabbitSelect label="Kind" value={form.kind} options={KIND_OPTIONS} onChange={(kind) => setForm({ ...form, kind })} />
        <RabbitSelect label="To" placeholder="To…" value={form.to} options={rabbitOptions} onChange={(to) => setForm({ ...form, to })} />
        <button type="submit" className="matrix-rabbits-primary">Add link</button>
      </form>
      <ul className="matrix-rabbit-events" aria-label="Links">
        {rabbitEdges.map((edge) => (
          <li key={edge.relationshipId}>{names.get(edge.from.ref) ?? "A rabbit"} {KIND_LABEL[edge.kind].toLowerCase()} {names.get(edge.to.ref) ?? "a rabbit"}
            <button type="button" className="matrix-rabbit-back" onClick={() => void remove(edge)}>Remove</button></li>
        ))}
      </ul>
    </div>
  );
}
