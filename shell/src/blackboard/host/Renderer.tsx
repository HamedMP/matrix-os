"use client";

/**
 * The renderer (spec 2797 → View spec, Component registry). Draws a view spec
 * with the built-in blocks: bound props are evaluated from source results
 * (fetched, then kept current by live `source.changed` frames) with the shared
 * expression evaluator; nothing a view says is executed. Unknown block types
 * render nothing. Every node carries its stable id, so the host can select it:
 * the context menu (right click, Shift+F10 or the menu key) opens the host's
 * menu for the innermost node under it.
 */
import type { KeyboardEvent, MouseEvent } from "react";
import { evaluateExpression, type BlackboardView, type ViewNode } from "@matrix-os/contracts/blackboard";
import { blockRegistry, BlockView, type BlockStatus } from "@matrix-os/blocks";

/** The data route's answer, and each live update: one result per source. */
export type SourceResults = Record<string, { ok: true; data: unknown } | { ok: false }>;

export interface RendererProps {
  view: BlackboardView;
  results: SourceResults | null;
  width: number;
  /** Draft ops from a running turn are drawn: nothing here is saved yet. */
  drafted?: boolean;
  selectedId?: string | null;
  onNodeMenu?(nodeId: string, x: number, y: number): void;
}

function scopeFor(view: BlackboardView, results: SourceResults | null): Record<string, unknown> {
  const data: Record<string, unknown> = { state: view.state ?? {} };
  for (const [name, result] of Object.entries(results ?? {})) {
    if (result.ok) data[name] = result.data;
  }
  return data;
}

function statusFor(node: ViewNode, view: BlackboardView, results: SourceResults | null): BlockStatus {
  if (!node.bind || Object.keys(node.bind).length === 0) return "ready";
  const roots = Object.values(node.bind).map((expression) => expression.split(/[.|\s]/, 1)[0]!);
  const sources = roots.filter((root) => Object.hasOwn(view.sources ?? {}, root));
  if (sources.some((root) => results?.[root]?.ok === false)) return "error";
  return sources.every((root) => results?.[root]?.ok === true) ? "ready" : "loading";
}

interface NodeViewProps {
  node: ViewNode;
  view: BlackboardView;
  scope: { data: Record<string, unknown> };
  results: SourceResults | null;
  width: number;
  selectedId: string | null;
}

function NodeView({ node, view, scope, results, width, selectedId }: NodeViewProps) {
  const definition = blockRegistry.get(node.type);
  if (!definition) return null;
  const data = Object.fromEntries(Object.entries(node.bind ?? {}).map(([prop, expression]) => [prop, evaluateExpression(expression, scope)]));
  const childWidth = node.type === "layout.grid" || node.type === "layout.split" ? Math.max(width / 2, 280) : width;
  return (
    <div className="bb-node" data-node-id={node.id} data-selected={node.id === selectedId ? "" : undefined}>
      <BlockView definition={definition} node={node} data={data} status={statusFor(node, view, results)} width={width} onEvent={() => undefined}>
        {(node.children ?? []).map((child) => (
          <NodeView key={child.id} node={child} view={view} scope={scope} results={results} width={childWidth} selectedId={selectedId} />
        ))}
      </BlockView>
    </div>
  );
}

function nodeIdAt(target: EventTarget): { id: string; element: Element } | null {
  const element = target instanceof Element ? target.closest("[data-node-id]") : null;
  const id = element?.getAttribute("data-node-id");
  return element && id ? { id, element } : null;
}

export function Renderer({ view, results, width, drafted, selectedId = null, onNodeMenu }: RendererProps) {
  const scope = { data: scopeFor(view, results) };
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const hit = onNodeMenu ? nodeIdAt(event.target) : null;
    if (!hit) return;
    event.preventDefault();
    onNodeMenu?.(hit.id, event.clientX, event.clientY);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const hit = onNodeMenu ? nodeIdAt(event.target) : null;
    if (!hit) return;
    event.preventDefault();
    const box = hit.element.getBoundingClientRect();
    onNodeMenu?.(hit.id, box.left + 16, box.top + 16);
  };
  return (
    <section aria-label={view.name} className="bb-view" data-draft={drafted ? "" : undefined} onContextMenu={onContextMenu} onKeyDown={onKeyDown}>
      <NodeView node={view.root} view={view} scope={scope} results={results} width={width} selectedId={selectedId} />
    </section>
  );
}
