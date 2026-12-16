/** Shared readers and styles for the work-across-computers blocks. Bound data is untrusted: trees are bounded. */
import type { CSSProperties } from "react";
import type { BlackboardStatusState } from "@matrix-os/brand/themes/blackboard/index";
import { statusOf } from "../agent/status.js";
import { record, text } from "../values.js";

const MAX_NODES = 500;
const MAX_DEPTH = 8;

export interface AgentNode {
  key: string;
  id: string;
  name: string;
  provider: string;
  computer: string;
  project: string;
  summary: string;
  status: BlackboardStatusState;
  pinned: boolean;
  level: number;
  children: AgentNode[];
}

/** Reads a `tree<runNode>`: one node or a list of nodes, each with optional `children`. */
export function readAgentTree(value: unknown): AgentNode[] {
  let budget = MAX_NODES;
  const walk = (input: unknown, level: number, parent: string): AgentNode[] => {
    const items = Array.isArray(input) ? input : [input];
    const nodes: AgentNode[] = [];
    items.forEach((item, index) => {
      const entry = record(item);
      const name = text(entry.name, 60);
      if (!name || budget <= 0) return;
      budget -= 1;
      const id = text(entry.id, 80);
      const key = `${parent}/${id || `n${index}`}`;
      const children = Array.isArray(entry.children) && level < MAX_DEPTH ? walk(entry.children, level + 1, key) : [];
      nodes.push({
        key,
        id,
        name,
        provider: text(entry.provider, 24),
        computer: text(entry.computer, 40),
        project: text(entry.project, 60),
        summary: text(entry.summary, 120),
        status: statusOf(entry.status),
        pinned: entry.pinned === true,
        level,
        children,
      });
    });
    return nodes;
  };
  return walk(value, 1, "");
}

/** Every node, depth first. */
export function flatten(nodes: AgentNode[]): AgentNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/** Keeps nodes whose name matches, with the parents that lead to them. */
export function filterTree(nodes: AgentNode[], query: string): AgentNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  return nodes.flatMap((node) => {
    const children = filterTree(node.children, needle);
    return node.name.toLowerCase().includes(needle) || children.length > 0 ? [{ ...node, children }] : [];
  });
}

export const mono: CSSProperties = { fontFamily: "ui-monospace, monospace" };

export const ellipsis: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

/** The accent edge a card waiting on the owner gets. */
export function edgeFor(status: BlackboardStatusState): string {
  return status === "needs-you" ? "1px solid var(--status-needs-you)" : "1px solid var(--ln)";
}

export const outlineButton: CSSProperties = {
  minHeight: 44,
  padding: "0 calc(var(--space) * 1.75)",
  borderRadius: "var(--r2)",
  border: "1px solid var(--ln2)",
  background: "transparent",
  color: "var(--tx)",
  font: "inherit",
  fontSize: 13,
  cursor: "pointer",
};
