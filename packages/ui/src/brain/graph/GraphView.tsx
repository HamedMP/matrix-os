import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Maximize2, Plus } from "lucide-react";
import { brainErrorCopy, type BrainGraph, type BrainGraphNodeType } from "@matrix-os/contracts/brain";
import { GraphFilters, type GraphFilterState } from "./GraphFilters.js";
import { GraphHoverCard } from "./GraphHoverCard.js";
import { GRAPH_TYPE_VARS, GRAPH_TYPES, layoutInputFor, nodeRadius, type Viewport } from "./graph-model.js";
import { placeGraphLabels, type GraphLabelPoint } from "./graph-labels.js";
import { useGraphLayout } from "./use-graph-layout.js";
import { useGraphPointer, type GraphHover } from "./use-graph-pointer.js";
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
  toolbarActions?: ReactNode;
  onOpenNote(path: string): void;
}

type Load = { status: "loading" } | { status: "error"; code: unknown } | { status: "ready"; graph: BrainGraph };

/** Paints one frame: edges, then nodes coloured by type, a ring on the selected/focus node, and labels. */
function drawGraph(canvas: HTMLCanvasElement, wrap: HTMLElement, graph: BrainGraph, positions: Float32Array, viewport: Viewport, selectedIndex: number): void {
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
  const labels: GraphLabelPoint[] = [];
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
    const selected = i === selectedIndex;
    if (node.linkCount < 2 && viewport.scale <= 1.4 && !selected) return;
    labels.push({ title: node.title.slice(0, 40), x: viewport.x + x * viewport.scale, y: viewport.y + y * viewport.scale,
      radius: radius * viewport.scale, priority: selected ? Number.MAX_SAFE_INTEGER : node.linkCount });
  });
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const font = getComputedStyle(wrap).fontFamily || "system-ui";
  context.font = `11px ${font}`;
  context.textAlign = "center";
  context.fillStyle = colors.label;
  for (const label of placeGraphLabels(labels, width, height, (text) => context.measureText(text).width)) {
    context.fillText(label.title, label.x, label.y);
  }
}

function readColors(element: HTMLElement): Record<BrainGraphNodeType | "edge" | "label" | "ring", string> {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim() || "currentColor";
  return {
    note: read(GRAPH_TYPE_VARS.note), person: read(GRAPH_TYPE_VARS.person), project: read(GRAPH_TYPE_VARS.project), daily: read(GRAPH_TYPE_VARS.daily),
    edge: read("--mxb-graph-edge"), label: read("--mxb-graph-label"), ring: read("--mxb-graph-ring"),
  };
}

function useGraphLoad(loadGraph: GraphViewProps["loadGraph"], focus: string | undefined, filters: GraphFilterState): Load {
  const [load, setLoad] = useState<Load>({ status: "loading" });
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
  return load;
}

/** Error and honest-empty overlays; nothing while loading or when there is a graph to draw. */
function GraphStageState({ load }: { load: Load }) {
  if (load.status === "error") return <div className="mxb-graph__state" role="alert">{brainErrorCopy(load.code)}</div>;
  if (load.status === "ready" && load.graph.nodes.length === 0) {
    return <div className="mxb-graph__state">No notes to show yet. Notes appear here once they link to each other.</div>;
  }
  return null;
}

interface GraphHeaderProps {
  graph: BrainGraph | null;
  settled: boolean;
  local: boolean;
  canLocal: boolean;
  openPath: string | null;
  toolbarActions?: ReactNode;
  onToggleLocal(): void;
  onOpen(path: string): void;
}

function GraphHeader({ graph, settled, local, canLocal, openPath, toolbarActions, onToggleLocal, onOpen }: GraphHeaderProps) {
  const nodeCount = graph?.nodes.length ?? 0;
  const linkCount = graph?.edges.length ?? 0;
  return (
    <header className="mxb-graph__header">
      <span className="mxb-graph__title">Graph</span>
      {graph ? (
        <span className="mxb-graph__meta">
          {nodeCount.toLocaleString()} {nodeCount === 1 ? "note" : "notes"} · {linkCount.toLocaleString()} {linkCount === 1 ? "link" : "links"}
          {graph.hiddenCount > 0 ? ` · ${graph.hiddenCount.toLocaleString()} more hidden` : ""}
          {graph.linksTruncated ? " · some links not shown" : ""}
          {!settled ? " · arranging…" : ""}
        </span>
      ) : null}
      <span className="mxb-graph__spacer" />
      {toolbarActions}
      <button type="button" className="mxb-button" aria-pressed={local} disabled={!canLocal} onClick={onToggleLocal}>
        {local ? "Whole graph" : "Local graph"}
      </button>
      <button type="button" className="mxb-button mxb-button--primary" disabled={!openPath} onClick={() => openPath && onOpen(openPath)}>Open note</button>
    </header>
  );
}

/** Graph (Figma A2/A7): canvas-drawn, laid out in a worker, pan and zoom, hover details, ring on selection. */
export function GraphView({ loadGraph, currentPath, toolbarActions, onOpenNote }: GraphViewProps) {
  const [filters, setFilters] = useState<GraphFilterState>({ types: GRAPH_TYPES, depth: 2, orphans: true });
  const [local, setLocal] = useState(false);
  const [selected, setSelected] = useState<string | null>(currentPath);
  const [hover, setHover] = useState<GraphHover | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const stageSize = useRef({ width: 0, height: 0 });

  const load = useGraphLoad(loadGraph, local && currentPath ? currentPath : undefined, filters);

  const graph = load.status === "ready" ? load.graph : null;
  const input = useMemo(() => (graph ? layoutInputFor(graph) : null), [graph]);
  const { positions, settled } = useGraphLayout(input);
  const selectedIndex = graph && selected ? graph.nodes.findIndex((node) => node.path === selected) : -1;

  const centerViewport = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    stageSize.current = { width, height };
    setViewport({ x: width / 2, y: height / 2, scale: 1 });
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !graph) return;
    centerViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const { width, height } = stageSize.current;
      const next = { width: wrap.clientWidth, height: wrap.clientHeight };
      if (next.width === width && next.height === height) return;
      stageSize.current = next;
      // Keep the same world point at the centre, preserving the user's pan and zoom.
      setViewport((current) => ({ ...current, x: current.x + (next.width - width) / 2, y: current.y + (next.height - height) / 2 }));
      setHover(null);
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [centerViewport, graph]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !graph || !positions || positions.length < graph.nodes.length * 2) return;
    const paint = () => drawGraph(canvas, wrap, graph, positions, viewport, selectedIndex);
    let frame = requestAnimationFrame(paint);
    const repaint = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    };
    const appearance = new MutationObserver(repaint);
    appearance.observe(canvas.ownerDocument.documentElement, { attributeFilter: ["data-studio-theme", "data-studio-v2"] });
    const system = window.matchMedia?.("(prefers-color-scheme: dark)");
    system?.addEventListener("change", repaint);
    return () => {
      appearance.disconnect();
      system?.removeEventListener("change", repaint);
      cancelAnimationFrame(frame);
    };
  }, [graph, positions, viewport, selectedIndex]);

  const pointer = useGraphPointer({ canvasRef, graph, positions, viewport, setViewport, setHover, setSelected });

  const hovered = hover && graph ? graph.nodes[hover.index] : null;
  const nodeCount = graph?.nodes.length ?? 0;
  const selectedNode = graph?.nodes[selectedIndex];
  const openPath = selectedNode?.path ?? (local ? currentPath : null);
  const selectByKey = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (!graph || nodeCount === 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let index: number;
    switch (event.key) {
      case "Home": index = 0; break;
      case "End": index = nodeCount - 1; break;
      case "ArrowRight":
      case "ArrowDown": index = (selectedIndex + 1) % nodeCount; break;
      case "ArrowLeft":
      case "ArrowUp": index = selectedIndex <= 0 ? nodeCount - 1 : selectedIndex - 1; break;
      case "Enter":
        event.preventDefault();
        if (openPath) onOpenNote(openPath);
        return;
      default: return;
    }
    event.preventDefault();
    setSelected(graph.nodes[index]!.path);
  };
  return (
    <section className="mxb-graph" aria-label="Graph">
      <GraphHeader graph={graph} settled={settled} local={local} canLocal={Boolean(currentPath)} openPath={openPath} toolbarActions={toolbarActions}
        onToggleLocal={() => setLocal((value) => !value)} onOpen={(path) => onOpenNote(path)} />
      <div className="mxb-graph__stage" ref={wrapRef}>
        <GraphStageState load={load} />
        <canvas
          ref={canvasRef}
          className="mxb-graph__canvas"
          aria-label={`Graph of ${nodeCount} notes`}
          aria-description="Use arrow keys to select a note, then Enter to open it."
          tabIndex={nodeCount > 0 ? 0 : undefined}
          onKeyDown={selectByKey}
          onPointerDown={pointer.onPointerDown}
          onPointerMove={pointer.onPointerMove}
          onPointerUp={pointer.onPointerUp}
          onPointerCancel={pointer.onPointerCancel}
          onLostPointerCapture={pointer.onPointerCancel}
          onPointerLeave={() => setHover(null)}
          onDoubleClick={() => selectedNode && onOpenNote(selectedNode.path)}
        />
        <div className="mxb-graph__accessibility" role="status">{selectedNode ? `${selectedNode.title} selected` : ""}</div>
        {hovered && hover ? <GraphHoverCard node={hovered} x={hover.x} y={hover.y} /> : null}
        <GraphFilters value={filters} counts={graph?.typeCounts ?? {}} local={local} studio={Boolean(toolbarActions)} onChange={setFilters} />
        <div className="mxb-graph__zoom">
          <button type="button" aria-label="Zoom in" onClick={() => setViewport((v) => ({ ...v, scale: Math.min(4, v.scale * 1.25) }))}><Plus size={14} aria-hidden="true" /></button>
          <span>{Math.round(viewport.scale * 100)}%</span>
          <button type="button" aria-label="Fit" onClick={centerViewport}><Maximize2 size={12} aria-hidden="true" /></button>
        </div>
      </div>
    </section>
  );
}
