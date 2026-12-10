import { useEffect, useState } from "react";
import { MAX_NODE_CHILDREN, type NodeChildrenResponse } from "@matrix-os/contracts/agents-orchestration";
import { StudioInfoTip } from "../studio/primitives/InfoTip.js";
import type { AgentsClient } from "./agents-client.js";

type ReadChildren = NonNullable<AgentsClient["nodes"]["children"]>;
type Caption = { name: string; count: number | null };

function verifiedCaption(reply: NodeChildrenResponse, parentNodeId: string, nodeId: string): Caption | null {
  if (reply.node.id !== parentNodeId || !reply.children.some(child => child.id === nodeId && child.parentNodeId === parentNodeId)) return null;
  // The endpoint caps its result without a cursor, so a full page cannot prove the total.
  const count = reply.children.length < MAX_NODE_CHILDREN ? reply.children.length : null;
  return { name: reply.node.name, count };
}

export function RunningSwarmCaption({ read, nodeId, parentNodeId }: {
  read: ReadChildren;
  nodeId: string;
  parentNodeId: string;
}) {
  const [result, setResult] = useState<{ read: ReadChildren; caption: Caption | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    read(parentNodeId, controller.signal).then(reply => {
      if (!controller.signal.aborted) setResult({ read, caption: verifiedCaption(reply, parentNodeId, nodeId) });
    }, (error: unknown) => {
      if (!controller.signal.aborted) console.warn("[agents] browser swarm unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => controller.abort();
  }, [read, nodeId, parentNodeId]);

  const caption = result?.read === read ? result.caption : null;
  if (!caption) return null;
  const { name, count } = caption;
  return <div className="agents-running-swarm-caption">
    <span>Swarm · {name}{count !== null && ` · spawned ${count} ${count === 1 ? "child" : "children"}`}</span>
    <StudioInfoTip label="About this swarm" position="left">The count covers this swarm’s children. Browser runs from other tasks can appear below.</StudioInfoTip>
  </div>;
}
