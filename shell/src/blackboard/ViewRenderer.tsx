"use client";

/**
 * Draws a view spec with the built-in blocks (slice). Bound props are
 * evaluated from source rows with the shared expression evaluator; nothing a
 * view says is executed. Unknown block types render nothing.
 */
import { evaluateExpression, type BlackboardView, type ViewNode } from "@matrix-os/contracts/blackboard";
import { blockRegistry, BlockView, type BlockStatus } from "@matrix-os/blocks";

export type SourceResults = Record<string, { rows: Record<string, unknown>[] } | { error: string }>;

function scopeFor(view: BlackboardView, results: SourceResults | null): Record<string, unknown> {
  const data: Record<string, unknown> = { state: view.state ?? {} };
  for (const [name, result] of Object.entries(results ?? {})) {
    if ("rows" in result) data[name] = result.rows;
  }
  return data;
}

function statusFor(node: ViewNode, results: SourceResults | null): BlockStatus {
  if (!node.bind || Object.keys(node.bind).length === 0) return "ready";
  if (!results) return "loading";
  const roots = Object.values(node.bind).map((expression) => expression.split(/[.|\s]/, 1)[0]!);
  return roots.some((root) => results[root] && "error" in results[root]!) ? "error" : "ready";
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

export function ViewRenderer({ view, results, width }: { view: BlackboardView; results: SourceResults | null; width: number }) {
  return <NodeView node={view.root} view={view} results={results} width={width} />;
}
