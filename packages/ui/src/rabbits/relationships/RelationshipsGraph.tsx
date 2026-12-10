import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { RABBIT_RELATIONSHIP_KINDS, type RabbitRelationship, type RabbitRelationshipKind, type RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { LoadError } from "../LoadError.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";
import { RabbitSelect } from "../RabbitSelect.js";

const KIND_LABEL: Record<RabbitRelationshipKind, string> = { works_with: "Works with", hands_off_to: "Hands off to", reviews: "Reviews", reports_to: "Reports to" };
/** Live Figma R.8 side legend: each kind in words. */
const KIND_HINT: Record<RabbitRelationshipKind, string> = {
  reports_to: "Who it answers to", hands_off_to: "Where its work goes next", reviews: "Who checks its work", works_with: "Shares tasks and memory",
};
const LEGEND_ORDER: readonly RabbitRelationshipKind[] = ["reports_to", "hands_off_to", "reviews", "works_with"];
const WIDTH = 720;
const ROW = 150;
// Two per row keeps neighbours far enough apart for a readable edge label between them (live Figma R.8 uses three rows).
const PER_ROW = 2;

type GraphRef = RabbitRelationship["from"];
const keyOf = (ref: GraphRef) => `${ref.kind}:${ref.ref}`;

/** The nodes R.8 draws: everyone in a link (rabbits it knows, and people). With no links yet, the owner's rabbits. */
function graphNodes(edges: readonly RabbitRelationship[], rabbits: readonly RabbitSummary[]): Array<{ key: string; ref: GraphRef }> {
  if (edges.length === 0) return rabbits.map((rabbit) => ({ key: `rabbit:${rabbit.rabbitId}`, ref: { kind: "rabbit", ref: rabbit.rabbitId } }));
  const known = new Set(rabbits.map((rabbit) => rabbit.rabbitId));
  const seen = new Map<string, GraphRef>();
  for (const edge of edges) for (const ref of [edge.from, edge.to]) {
    if (ref.kind === "rabbit" && !known.has(ref.ref)) continue;
    seen.set(keyOf(ref), ref);
  }
  return [...seen].map(([key, ref]) => ({ key, ref }));
}

/** People on the top row (who rabbits answer to), rabbits in rows of two below, each row centred. */
function layout(nodes: ReadonlyArray<{ key: string; ref: GraphRef }>) {
  const people = nodes.filter((node) => node.ref.kind === "person");
  const rabbitNodes = nodes.filter((node) => node.ref.kind === "rabbit");
  const rows: Array<typeof nodes> = [];
  if (people.length) rows.push(people);
  for (let index = 0; index < rabbitNodes.length; index += PER_ROW) rows.push(rabbitNodes.slice(index, index + PER_ROW));
  const positions = new Map<string, { x: number; y: number }>() as Map<string, { x: number; y: number }> & { height: number };
  rows.forEach((row, rowIndex) => row.forEach((node, index) => {
    positions.set(node.key, { x: (WIDTH / (row.length + 1)) * (index + 1), y: 60 + rowIndex * ROW });
  }));
  positions.height = Math.max(200, 60 + rows.length * ROW);
  return positions;
}

type Point = { x: number; y: number };
/** A node covers its 40 px avatar and the name and caption under it. */
const covers = (node: Point, at: Point) => Math.abs(at.x - node.x) <= 90 && at.y >= node.y - 30 && at.y <= node.y + 60;
/** Where an edge's label goes: the midpoint, or the nearest point along the line that no node covers (visual-qa R.8 P1). */
/** Two labels stack when their pills (about 70 × 18 px) overlap, e.g. two lines crossing at one midpoint. */
const stacks = (label: Point, at: Point) => Math.abs(at.x - label.x) <= 70 && Math.abs(at.y - label.y) <= 18;
function labelPoint(from: Point, to: Point, nodes: readonly Point[], placed: Point[]): Point {
  const along = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
  for (const t of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
    const at = along(t);
    if (nodes.some((node) => covers(node, at)) || placed.some((label) => stacks(label, at))) continue;
    placed.push(at);
    return at;
  }
  const fallback = along(0.5);
  placed.push(fallback);
  return fallback;
}

/** R.8 Relationships: rabbits on a ring, edges by kind; hand-off and reports-to cycles are refused by the server. */
const KIND_OPTIONS = RABBIT_RELATIONSHIP_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] }));
const RABBIT_DRAG_TYPE = "application/x-matrix-rabbit";

export function RelationshipsGraph({ client, rabbits, onBack }: { client: RabbitsClient; rabbits: readonly RabbitSummary[]; onBack: () => void }) {
  const [edges, setEdges] = useState<RabbitRelationship[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [form, setForm] = useState<{ from: string; to: string; kind: RabbitRelationshipKind }>({ from: "", to: "", kind: "hands_off_to" });
  const dragSource = useRef<{ client: RabbitsClient; rabbitId: string } | null>(null);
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

  const byId = new Map(rabbits.map((rabbit) => [rabbit.rabbitId, rabbit]));
  const all = edges ?? [];
  const nodes = graphNodes(all, rabbits);
  const positions = layout(nodes);
  const unlinked = rabbits.filter((rabbit) => !positions.has(`rabbit:${rabbit.rabbitId}`));
  const nameOf = (ref: GraphRef) => ref.kind === "person" ? ref.ref : byId.get(ref.ref)?.name ?? "A rabbit";
  const add = async (from: string, to: string, kind: RabbitRelationshipKind) => {
    if (!byId.has(from) || !byId.has(to) || from === to) return;
    try {
      await client.relationships.add({ fromRabbitId: from, toRabbitId: to, kind });
      setError(null);
      setGeneration((value) => value + 1);
    } catch (failure: unknown) {
      const code = failure instanceof RabbitsClientError ? failure.code : "unavailable";
      setError(code === "conflict" ? `That would make a loop: ${KIND_LABEL[kind].toLowerCase()} can't go in a circle.` : "That link didn't save.");
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void add(form.from, form.to, form.kind);
  };
  const startDrag = (event: DragEvent, rabbitId: string) => {
    dragSource.current = { client, rabbitId };
    event.dataTransfer.effectAllowed = "link";
    event.dataTransfer.setData(RABBIT_DRAG_TYPE, rabbitId);
  };
  const dragFrom = (target: string) => {
    const source = dragSource.current;
    return source?.client === client && source.rabbitId !== target ? source.rabbitId : null;
  };
  const drop = (event: DragEvent, rabbitId: string) => {
    const from = dragFrom(rabbitId);
    dragSource.current = null;
    if (!from) return;
    event.preventDefault();
    void add(from, rabbitId, "hands_off_to");
  };
  const dragProps = (rabbitId: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => startDrag(event, rabbitId),
    onDragEnd: () => { dragSource.current = null; },
    onDragOver: (event: DragEvent) => {
      if (dragFrom(rabbitId)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "link";
      }
    },
    onDrop: (event: DragEvent) => drop(event, rabbitId),
  });
  const remove = async (edge: RabbitRelationship) => {
    try {
      await client.relationships.remove(edge.relationshipId);
      setGeneration((value) => value + 1);
    } catch (failure: unknown) {
      console.warn("[rabbits] relationship remove failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      setError("That link wasn't removed.");
    }
  };
  const rabbitOptions = rabbits.map((rabbit) => ({ value: rabbit.rabbitId, label: rabbit.name }));
  const height = positions.height;
  const nodePoints = nodes.map((node) => positions.get(node.key)!);
  const placedLabels: Point[] = [];
  return (
    <div className="matrix-rabbit-relationships">
      <header className="matrix-rabbits-header">
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back</button>
        <h1>Relationships</h1>
        <span className="matrix-rabbits-count">Rabbits and people · {all.length} {all.length === 1 ? "link" : "links"}</span>
      </header>
      {error && edges === null ? <LoadError message={error} onRetry={() => { setError(null); setGeneration((value) => value + 1); }} />
        : error ? <div className="matrix-rabbits-stale" role="alert">{error}</div> : null}
      <div className="matrix-rabbit-relationships-body">
        <div className="matrix-rabbit-graph" role="img" aria-label={`Relationships graph: ${all.length} ${all.length === 1 ? "link" : "links"}`} style={{ width: WIDTH, height }}>
          <svg width={WIDTH} height={height} aria-hidden="true">
            <defs><marker id="matrix-rabbit-arrow" viewBox="0 0 10 10" refX="26" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="currentColor" /></marker></defs>
            {all.map((edge) => {
              const from = positions.get(keyOf(edge.from));
              const to = positions.get(keyOf(edge.to));
              if (!from || !to) return null;
              return <line key={edge.relationshipId} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="currentColor" strokeWidth={1.2}
                markerEnd={edge.kind === "works_with" ? undefined : "url(#matrix-rabbit-arrow)"} />;
            })}
          </svg>
          {nodes.map((node) => {
            const point = positions.get(node.key)!;
            const rabbit = node.ref.kind === "rabbit" ? byId.get(node.ref.ref) : undefined;
            return <span key={node.key} data-node={node.key} className="matrix-rabbit-graph-node" style={{ left: point.x, top: point.y }}
              {...(rabbit ? dragProps(rabbit.rabbitId) : {})}>
              {rabbit ? <RabbitAvatar look={rabbit.look} size={40} /> : <span className="matrix-rabbit-graph-person" aria-hidden="true">{nameOf(node.ref).slice(0, 1).toUpperCase()}</span>}
              <span className="matrix-rabbit-graph-name">{nameOf(node.ref)}</span>
              <span className="matrix-rabbit-caption">{rabbit ? rabbit.career : "Person"}</span>
            </span>;
          })}
          {/* Labels paint after the nodes so a line crossing near a rabbit never hides its label. */}
          {all.map((edge) => {
            const from = positions.get(keyOf(edge.from));
            const to = positions.get(keyOf(edge.to));
            if (!from || !to) return null;
            const at = labelPoint(from, to, nodePoints, placedLabels);
            return <span key={edge.relationshipId} className="matrix-rabbit-graph-edge-label" style={{ left: at.x, top: at.y }}>
              {KIND_LABEL[edge.kind].toLowerCase()}</span>;
          })}
        </div>
        <aside className="matrix-rabbit-graph-legend" aria-labelledby="rabbit-graph-legend">
          <h2 id="rabbit-graph-legend">Relationships</h2>
          <dl>
            {LEGEND_ORDER.map((kind) => <div key={kind}><dt>{KIND_LABEL[kind].toLowerCase()}</dt><dd>{KIND_HINT[kind]}</dd></div>)}
          </dl>
          {rabbits.length > 1 ? (
            <p className="matrix-rabbit-caption">Drag between rabbits to link hand-offs.</p>
          ) : null}
          {unlinked.length > 0 ? (
            <details className="matrix-rabbit-graph-unlinked">
              <summary>Unlinked rabbits</summary>
              <ul>
                {unlinked.map((rabbit) => (
                  <li key={rabbit.rabbitId} data-node={`rabbit:${rabbit.rabbitId}`} {...dragProps(rabbit.rabbitId)}>
                    <RabbitAvatar look={rabbit.look} size={24} />
                    {rabbit.name}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </aside>
      </div>
      <form className="matrix-hatch-options" onSubmit={submit} aria-label="Add a link">
        <RabbitSelect label="From" placeholder="From…" value={form.from} options={rabbitOptions} onChange={(from) => setForm({ ...form, from })} />
        <RabbitSelect label="Kind" value={form.kind} options={KIND_OPTIONS} onChange={(kind) => setForm({ ...form, kind })} />
        <RabbitSelect label="To" placeholder="To…" value={form.to} options={rabbitOptions} onChange={(to) => setForm({ ...form, to })} />
        <button type="submit" className="matrix-rabbits-primary">Add link</button>
      </form>
      <ul className="matrix-rabbit-events" aria-label="Links">
        {all.map((edge) => (
          <li key={edge.relationshipId}>{nameOf(edge.from)} {KIND_LABEL[edge.kind].toLowerCase()} {nameOf(edge.to)}
            <button type="button" className="matrix-rabbit-back" onClick={() => void remove(edge)}>Remove</button></li>
        ))}
      </ul>
    </div>
  );
}
