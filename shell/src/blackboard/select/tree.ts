/**
 * Finding nodes by their stable id and the JSON pointers that edit them. Used
 * by the host menu ("Change with Matrix", Move up and Move down) and by the
 * composer's target chip.
 */
import type { BlackboardView, JsonPatchOp, ViewNode } from "@matrix-os/contracts/blackboard";
import { blockRegistry } from "@matrix-os/blocks";

const MAX_LABEL = 32;

interface Located {
  node: ViewNode;
  /** Pointer to the parent node, with the node's index among its children. */
  parent: { path: string; index: number; count: number } | null;
}

export function locate(view: BlackboardView, nodeId: string): Located | null {
  if (view.root.id === nodeId) return { node: view.root, parent: null };
  const walk = (node: ViewNode, path: string): Located | null => {
    const children = node.children ?? [];
    for (const [index, child] of children.entries()) {
      if (child.id === nodeId) return { node: child, parent: { path, index, count: children.length } };
      const found = walk(child, `${path}/children/${index}`);
      if (found) return found;
    }
    return null;
  };
  return walk(view.root, "/root");
}

/** Moves a node one place among its siblings, or null when it cannot move that way. */
export function moveOps(view: BlackboardView, nodeId: string, delta: -1 | 1): JsonPatchOp[] | null {
  const located = locate(view, nodeId);
  if (!located?.parent) return null;
  const { path, index, count } = located.parent;
  const to = index + delta;
  if (to < 0 || to >= count) return null;
  return [
    { op: "remove", path: `${path}/children/${index}` },
    { op: "add", path: `${path}/children/${to}`, value: located.node },
  ];
}

function words(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.length > MAX_LABEL ? `${trimmed.slice(0, MAX_LABEL - 1)}…` : trimmed;
}

/** What the composer calls a node: the view's name for the root, else its label, title or text, else its block's name. */
export function nodeLabel(view: BlackboardView, nodeId: string): string | null {
  const located = locate(view, nodeId);
  if (!located) return null;
  if (!located.parent) return words(view.name) ?? "This view";
  const props = located.node.props ?? {};
  return words(props.label) ?? words(props.title) ?? words(props.text)
    ?? blockRegistry.get(located.node.type)?.manifest.a11y.label ?? located.node.type;
}
