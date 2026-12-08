import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { brainErrorCopy, type BrainGraph, type BrainGraphNodeType } from "@matrix-os/contracts/brain";
import { GraphFilters, type GraphFilterState } from "./GraphFilters.js";
import { GraphHoverCard } from "./GraphHoverCard.js";
import { GRAPH_TYPE_VARS, GRAPH_TYPES, hitTest, layoutInputFor, nodeRadius, type Viewport } from "./graph-model.js";
import { useGraphLayout } from "./use-graph-layout.js";
import "./graph.css";

export interface GraphQueryInput {
  focus?: string;
  depth: number;
  types: readonly BrainGraphNodeType[];
  orphans: boolean;
}

export interface GraphViewProps {
  loadGraph(query: GraphQueryInput, signal: AbortSignal): Promise<BrainGraph>;
  /** The note open in the editor; "Local graph" centres on it. */
  currentPath: string | null;
  onOpenNote(path: string): void;
}

type Load = { status: "loading" } | { status: "error"; code: unknown } | { status: "ready"; graph: BrainGraph };

function readColors(element: HTMLElement): Record<BrainGraphNodeType | "edge" | "label" | "ring", string> {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim() || "currentColor";
  return {
    note: read(GRAPH_TYPE_VARS.note), person: read(GRAPH_TYPE_VARS.person), project: read(GRAPH_TYPE_VARS.project), daily: read(GRAPH_TYPE_VARS.daily),
    edge: read("--mxb-graph-edge"), label: read("--mxb-graph-label"), ring: read("--mxb-graph-ring"),
  };
}

/** Graph (Figma A2/A7): canvas-drawn, laid out in a worker, pan and zoom, hover details, ring on selection. */
export function GraphView({ loadGraph, currentPath, onOpenNote }: GraphViewProps) {
  const [filters, setFilters] = useState<GraphFilterState>({ types: GRAPH_TYPES, depth: 2, orphans: true });
  const [local, setLocal] = useState(false);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<{ index: number; x: number; y: number } | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  const focus = local && currentPath ? currentPath : undefined;
  useEffect(() => {
    const controller = new AbortController();
    setLoad((current) => (current.status === "ready" ? current : { status: "loading" }));
    loadGraph({ focus, depth: filters.depth, types: filters.types, orphans: filters.orphans }, controller.signal)
      .then((graph) => { if (!controller.signal.aborted) setLoad({ status: "ready", graph }); })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({ status: "error", code: (error as { code?: unknown } | null)?.code });
      });
    return () => controller.abort();
  }, [loadGraph, focus, filters]);

  const graph = load.status === "ready" ? load.graph : null;
  const input = useMemo(() => (graph ? layoutInputFor(graph) : null), [graph]);
  const { positions, settled } = useGraphLayout(input);
  const selectedIndex = graph && selected ? graph.nodes.findIndex((node) => node.path === selected) : -1;

  // Centre the layout once per graph.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !graph) return;
    setViewport({ x: wrap.clientWidth / 2, y: wrap.clientHeight / 2, scale: 1 });
  }, [graph]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !graph || !positions || positions.length < graph.nodes.length * 2) return;
    const frame = requestAnimationFrame(() => {
      const ratio = window.devicePixelRatio || 1;
      const width = wrap.clientWidth;
      const height = wrap.clientHeight;
      if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
        canvas.width = width * ratio;
        canvas.height = height * ratio;
      }
      const context = canvas.getContext("2d");
      if (!context) return;
      const colors = readColors(wrap);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.translate(viewport.x, viewport.y);
      context.scale(viewport.scale, viewport.scale);
      const index = new Map(graph.nodes.map((node, i) => [node.id, i]));
      context.strokeStyle = colors.edge;
      context.lineWidth = 1 / viewport.scale;
      context.beginPath();
      for (const edge of graph.edges) {
        const a = index.get(edge.source);
        const b = index.get(edge.target);
        if (a === undefined || b === undefined) continue;
        context.moveTo(positions[a * 2]!, positions[a * 2 + 1]!);
        context.lineTo(positions[b * 2]!, positions[b * 2 + 1]!);
      }
      context.stroke();
      context.font = `${11 / viewport.scale}px var(--font-sans, system-ui)`;
      context.textAlign = "center";
      graph.nodes.forEach((node, i) => {
        const x = positions[i * 2]!;
        const y = positions[i * 2 + 1]!;
        const radius = nodeRadius(node);
        context.fillStyle = colors[node.type];
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
        if (i === selectedIndex || (graph.focus && node.path === graph.focus)) {
          context.strokeStyle = colors.ring;
          context.lineWidth = 3 / viewport.scale;
          context.beginPath();
          context.arc(x, y, radius + 3, 0, Math.PI * 2);
          context.stroke();
        }
        if (node.linkCount >= 2 || viewport.scale > 1.4 || i === selectedIndex) {
          context.fillStyle = colors.label;
          context.fillText(node.title.slice(0, 40), x, y + radius + 13 / viewport.scale);
        }
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [graph, positions, viewport, selectedIndex]);

  const pointFor = (event: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, vx: viewport.x, vy: viewport.y, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = drag.current;
    if (active) {
      const dx = event.clientX - active.x;
      const dy = event.clientY - active.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) active.moved = true;
      if (active.moved) { setViewport((current) => ({ ...current, x: active.vx + dx, y: active.vy + dy })); return; }
    }
    if (!graph || !positions) return;
    const point = pointFor(event);
    const index = hitTest(graph.nodes, positions, viewport, point.x, point.y);
    setHover(index >= 0 ? { index, x: point.x, y: point.y } : null);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = drag.current;
    drag.current = null;
    if (!active || active.moved || !graph || !positions) return;
    const point = pointFor(event);
    const index = hitTest(graph.nodes, positions, viewport, point.x, point.y);
    setSelected(index >= 0 ? graph.nodes[index]!.path : null);
  };
  const onWheel = useCallback((event: WheelEvent) => {
    event.preventDefault();
    const rect = (event.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    setViewport((current) => {
      const scale = Math.min(4, Math.max(0.2, current.scale * Math.exp(-event.deltaY * 0.0015)));
      return { scale, x: sx - ((sx - current.x) / current.scale) * scale, y: sy - ((sy - current.y) / current.scale) * scale };
    });
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [onWheel, graph]);

  const openPath = selected ?? (local ? currentPath : null);
  const hovered = hover && graph ? graph.nodes[hover.index] : null;
  const nodeCount = graph?.nodes.length ?? 0;
  return (
    <section className="mxb-graph" aria-label="Graph">
      <header className="mxb-graph__header">
        <span className="mxb-graph__title">Graph</span>
        {graph ? (
          <span className="mxb-graph__meta">
            {nodeCount.toLocaleString()} {nodeCount === 1 ? "note" : "notes"} · {graph.edges.length.toLocaleString()} links
            {graph.hiddenCount > 0 ? ` · ${graph.hiddenCount.toLocaleString()} more hidden` : ""}
            {!settled ? " · arranging…" : ""}
          </span>
        ) : null}
        <span className="mxb-graph__spacer" />
        <button type="button" className="mxb-button" aria-pressed={local} disabled={!currentPath} onClick={() => setLocal((value) => !value)}>
          {local ? "Whole graph" : "Local graph"}
        </button>
        <button type="button" className="mxb-button mxb-button--primary" disabled={!openPath} onClick={() => openPath && onOpenNote(openPath)}>Open note</button>
      </header>
      <div className="mxb-graph__stage" ref={wrapRef}>
        {load.status === "error" ? (
          <div className="mxb-graph__state" role="alert">{brainErrorCopy(load.code)}</div>
        ) : graph && graph.nodes.length === 0 ? (
          <div className="mxb-graph__state">No notes to show yet. Notes appear here once they link to each other.</div>
        ) : null}
        <canvas
          ref={canvasRef}
          className="mxb-graph__canvas"
          aria-label={`Graph of ${nodeCount} notes`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => setHover(null)}
          onDoubleClick={() => selected && onOpenNote(selected)}
        />
        {hovered && hover ? <GraphHoverCard node={hovered} x={hover.x} y={hover.y} /> : null}
        <GraphFilters value={filters} counts={graph?.typeCounts ?? {}} local={local} onChange={setFilters} />
        <div className="mxb-graph__zoom">
          <button type="button" aria-label="Zoom in" onClick={() => setViewport((v) => ({ ...v, scale: Math.min(4, v.scale * 1.25) }))}>+</button>
          <span>{Math.round(viewport.scale * 100)}%</span>
          <button type="button" aria-label="Fit" onClick={() => { const wrap = wrapRef.current; if (wrap) setViewport({ x: wrap.clientWidth / 2, y: wrap.clientHeight / 2, scale: 1 }); }}>⤢</button>
        </div>
      </div>
    </section>
  );
}
