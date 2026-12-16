"use client";

/**
 * The renderer (spec 2797 → View spec, Component registry). Draws a view spec
 * with the built-in blocks: bound props are evaluated from source results
 * (fetched, then kept current by live `source.changed` frames) with the shared
 * expression evaluator; nothing a view says is executed. Owner-made blocks
 * (`owner.<slug>`) draw in the app sandbox (`OwnerBlock`); unknown block types
 * render nothing. A block's events go to `onAction`, which runs the node's own
 * action. Every node carries its stable id, so the host can select it: the
 * context menu (right click, Shift+F10 or the menu key) opens the host's menu
 * for the innermost node under it.
 */
import type { KeyboardEvent, MouseEvent } from "react";
import { evaluateExpression, OWNER_BLOCK_TYPE, type BlackboardView, type OwnerBlockInfo, type Theme, type ViewNode } from "@matrix-os/contracts/blackboard";
import { blockRegistry, BlockView, type BlockStatus } from "@matrix-os/blocks";
import { OwnerBlock } from "./OwnerBlock";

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
  /** A block emitted an event: the host runs the node's action for it. */
  onAction?(nodeId: string, event: string, payload: unknown): void;
  /** The owner's own blocks, by type, and what they need to draw; `framed: false` where their frame cannot run. */
  owner?: { blocks: ReadonlyMap<string, OwnerBlockInfo>; theme: Theme; gatewayUrl: string; framed?: boolean };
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

/** What every node of one drawing shares. */
interface DrawContext {
  view: BlackboardView;
  scope: { data: Record<string, unknown> };
  results: SourceResults | null;
  selectedId: string | null;
  onAction?: RendererProps["onAction"];
  owner?: RendererProps["owner"];
}

function NodeView({ node, width, draw }: { node: ViewNode; width: number; draw: DrawContext }) {
  const data = Object.fromEntries(Object.entries(node.bind ?? {}).map(([prop, expression]) => [prop, evaluateExpression(expression, draw.scope)]));
  const onEvent = (event: string, payload: unknown) => draw.onAction?.(node.id, event, payload);
  const status = statusFor(node, draw.view, draw.results);
  const selected = node.id === draw.selectedId ? "" : undefined;
  if (OWNER_BLOCK_TYPE.test(node.type)) {
    const block = draw.owner?.blocks.get(node.type);
    if (!block || !draw.owner) return null;
    return (
      <div className="bb-node" data-node-id={node.id} data-selected={selected}>
        <OwnerBlock
          key={`${block.type}@${block.revision}`}
          block={block} node={node} data={data} status={status} width={width}
          theme={draw.owner.theme} gatewayUrl={draw.owner.gatewayUrl} framed={draw.owner.framed} onEvent={onEvent}
        />
      </div>
    );
  }
  const definition = blockRegistry.get(node.type);
  if (!definition) return null;
  const childWidth = node.type === "layout.grid" || node.type === "layout.split" ? Math.max(width / 2, 280) : width;
  return (
    <div className="bb-node" data-node-id={node.id} data-selected={selected}>
      <BlockView definition={definition} node={node} data={data} status={status} width={width} onEvent={onEvent}>
        {(node.children ?? []).map((child) => <NodeView key={child.id} node={child} width={childWidth} draw={draw} />)}
      </BlockView>
    </div>
  );
}

function nodeIdAt(target: EventTarget): { id: string; element: Element } | null {
  const element = target instanceof Element ? target.closest("[data-node-id]") : null;
  const id = element?.getAttribute("data-node-id");
  return element && id ? { id, element } : null;
}

export function Renderer({ view, results, width, drafted, selectedId = null, onNodeMenu, onAction, owner }: RendererProps) {
  const draw: DrawContext = { view, scope: { data: scopeFor(view, results) }, results, selectedId, onAction, owner };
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
      <NodeView node={view.root} width={width} draw={draw} />
    </section>
  );
}
