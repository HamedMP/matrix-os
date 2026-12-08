import { useCallback, useState } from "react";
import type { AgentNode } from "@matrix-os/contracts/mobile";

import type { SpawnChoice } from "@/components/session/SpawnPicker";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { useChildren } from "@/lib/session/use-children";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Steer, spawn and children for one session (MB-V4..V6). Hidden entirely on a computer without the agents API. */
export function useSessionAgents(computerId: string, sessionId: string, name: string, labelOf: (computerId: string | null) => string = () => "This computer") {
  const client = useMobileClient();
  const { nodeId, children } = useChildren(computerId, sessionId, labelOf);
  const [sheet, setSheet] = useState<"steer" | "spawn" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; message: string } | null>(null);

  const run = useCallback(async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setSheet(null);
      setNotice({ tone: "info", message: done });
    } catch (failure: unknown) {
      console.warn("[session] agent action failed", failure instanceof Error ? failure.name : typeof failure);
      setError(failure instanceof FeatureUnsupportedError ? "Update Matrix on this computer to do this from the phone." : "Couldn't reach the agent. Try again.");
    } finally {
      setBusy(false);
    }
  }, []);

  const steer = useCallback((text: string) => run(async () => {
    if (!nodeId) throw new Error("No agent in this session");
    await client.computer(computerId).agents.nodes.send(nodeId, { text });
  }, "Sent. The agent reads it at its next step."), [client, computerId, nodeId, run]);

  const spawn = useCallback((choice: SpawnChoice) => run(async () => {
    const target = choice.target === "computer" ? (choice.computerId ?? computerId) : computerId;
    await client.computer(target).agents.spawn({
      target: choice.target,
      ...(choice.target === "computer" && choice.computerId ? { computerId: choice.computerId } : {}),
      harness: choice.harness,
      ...(choice.task ? { task: choice.task } : {}),
      name: `${name}-child`.slice(0, 64),
      ...(nodeId ? { parentNodeId: nodeId } : {}),
      background: true,
      clientRequestId: requestId(),
    });
  }, "Spawned. It shows below when it starts."), [client, computerId, name, nodeId, run]);

  return {
    children: children as AgentNode[] | null,
    /** Steer needs an agent node; a plain shell has none. */
    canSteer: nodeId !== null,
    steerOpen: sheet === "steer",
    spawnOpen: sheet === "spawn",
    openSteer: () => { setError(null); setSheet("steer"); },
    openSpawn: () => { setError(null); setSheet("spawn"); },
    close: () => setSheet(null),
    busy,
    error,
    notice,
    steer,
    spawn,
  };
}
