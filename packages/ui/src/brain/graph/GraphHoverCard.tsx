import type { BrainGraphNode } from "@matrix-os/contracts/brain";
import { relativeTime } from "./graph-model.js";

/** Hover details (Figma A2): title, link count and last edit. Positioned by the canvas, never shifts layout. */
export function GraphHoverCard({ node, x, y }: { node: BrainGraphNode; x: number; y: number }) {
  return (
    <div className="mxb-graph-hover" style={{ transform: `translate(${Math.round(x + 12)}px, ${Math.round(y - 48)}px)` }} role="tooltip">
      <div className="mxb-graph-hover__title">{node.title}</div>
      <div className="mxb-graph-hover__meta">
        {node.linkCount} {node.linkCount === 1 ? "link" : "links"} · edited {relativeTime(node.updatedAt)}
      </div>
    </div>
  );
}
