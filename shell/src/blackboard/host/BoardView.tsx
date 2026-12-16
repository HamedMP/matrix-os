"use client";

/**
 * Draws the home view with the built-in blocks, minimally, until the renderer
 * (C3) replaces it with live sources, drafts and selection. Bound props are
 * evaluated from source rows with the shared expression evaluator; nothing a
 * view says is executed. Unknown block types render nothing.
 */
import { evaluateExpression, type BlackboardView, type ViewNode } from "@matrix-os/contracts/blackboard";
import { blockRegistry, BlockView, type BlockStatus } from "@matrix-os/blocks";

/** The data route's answer: one result per source. */
export type SourceResults = Record<string, { ok: true; data: unknown } | { ok: false }>;

function scopeFor(view: BlackboardView, results: SourceResults | null): Record<string, unknown> {
  const data: Record<string, unknown> = { state: view.state ?? {} };
  for (const [name, result] of Object.entries(results ?? {})) {
    if (result.ok) data[name] = result.data;
  }
  return data;
}

function statusFor(node: ViewNode, results: SourceResults | null): BlockStatus {
  if (!node.bind || Object.keys(node.bind).length === 0) return "ready";
  if (!results) return "loading";
  const roots = Object.values(node.bind).map((expression) => expression.split(/[.|\s]/, 1)[0]!);
  return roots.some((root) => results[root]?.ok === false) ? "error" : "ready";
}

function NodeView({ node, view, results, width }: { node: ViewNode; view: BlackboardView; results: SourceResults | null; width: number }) {
  const definition = blockRegistry.get(node.type);
  if (!definition) return null;
  const scope = { data: scopeFor(view, results) };
  const data = Object.fromEntries(Object.entries(node.bind ?? {}).map(([prop, expression]) => [prop, evaluateExpression(expression, scope)]));
  const childWidth = node.type === "layout.grid" || node.type === "layout.split" ? Math.max(width / 2, 280) : width;
  return (
    <BlockView definition={definition} node={node} data={data} status={statusFor(node, results)} width={width} onEvent={() => undefined}>
      {(node.children ?? []).map((child) => (
        <NodeView key={child.id} node={child} view={view} results={results} width={childWidth} />
      ))}
    </BlockView>
  );
}

export function BoardView({ view, results, width }: { view: BlackboardView; results: SourceResults | null; width: number }) {
  return (
    <section aria-label={view.name} className="bb-view">
      <NodeView node={view.root} view={view} results={results} width={width} />
    </section>
  );
}
