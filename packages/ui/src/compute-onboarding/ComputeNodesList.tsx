import { Server } from "lucide-react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

function capacityLine(node: ComputeNode): string {
  if (!node.capacity) return "capacity unknown";
  const { memory, cpu, maxConcurrentAgents } = node.capacity;
  const used = Math.round(((memory.totalBytes - memory.availableBytes) / memory.totalBytes) * 100);
  return `RAM ${used}% · load ${cpu.load1m.toFixed(1)} / ${cpu.cores} cores · up to ${maxConcurrentAgents} agents`;
}

/** Your computers with health, capacity and fix cards (Figma 87.3, 87.4). */
export function ComputeNodesList({ client }: { client: ComputeNodesClient }) {
  const nodes = useSectionResource((signal) => client.list({ signal }), "compute-nodes");
  if (!nodes.data) return nodes.status === "error" ? <SectionError title="Computers unavailable" onRetry={nodes.reload} /> : <SectionLoading slow={nodes.slow} label="Loading computers" />;
  if (nodes.data.length === 0) return <EmptyState icon={Server} title="No computers yet" description="Run the command above on a machine." />;
  return (
    <section className="sx-body" aria-label="Your computers">
      <SectionHeader label="Your computers" count={nodes.data.length} />
      {nodes.data.map((node) => (
        <div key={node.id} className="sx-card" data-dim={node.online ? undefined : "true"} data-testid="compute-node">
          <div className="sx-list-row">
            <span className="st-dot" data-state={node.online ? "connected" : "offline"} aria-hidden />
            <span className="sx-card-title">{node.displayName}</span>
            <span className="sx-meta">{node.os} · {node.transport}</span>
            <span className="sx-spacer" />
            <Pill tone={node.online ? "done" : "neutral"}>{node.online ? "Online" : "Offline"}</Pill>
          </div>
          <span className="sx-meta">{capacityLine(node)}</span>
          {node.issue ? (
            <div className="sx-banner" role="status">
              <span>{node.issue.message}</span>
              {node.issue.fixCommand ? <code className="sx-mono">{node.issue.fixCommand}</code> : null}
            </div>
          ) : null}
        </div>
      ))}
    </section>
  );
}
