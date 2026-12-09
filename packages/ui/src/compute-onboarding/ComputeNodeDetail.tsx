import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode, ComputeOs, ReadinessCheck } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button";
import { relativeAge } from "../studio/model/current-computer.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { ReadinessChecklist } from "./ReadinessChecklist.js";
import { useLiveRefresh } from "../mission-control/use-live-refresh.js";

const OS_NAME: Record<ComputeOs, string> = { linux: "Linux", macos: "macOS", windows_wsl: "Windows (WSL)", raspberry_pi: "Raspberry Pi" };
const READINESS_REFRESH_MS = 15_000;
const gb = (bytes: number) => Math.round(bytes / 1e9);

/** The facts card of a paired computer's detail (3g.8 chevron): only what the node reported. */
export function computeNodeFacts(node: ComputeNode, now: number): Array<{ label: string; value: string }> {
  const facts = [
    { label: "Connection", value: node.transport === "tailscale" ? "Tailscale" : "SSH" },
    { label: "Agent", value: `matrix-node v${node.agentVersion}` },
    { label: "Platform", value: `${node.osLabel ?? OS_NAME[node.os]} · ${node.arch}` },
  ];
  const capacity = node.capacity;
  if (capacity) {
    facts.push(
      { label: "Memory", value: `${gb(capacity.memory.availableBytes)} / ${gb(capacity.memory.totalBytes)} GB free` },
      { label: "CPU", value: `${capacity.cpu.cores} cores · load ${capacity.cpu.load1m}` },
      { label: "Disk", value: `${gb(capacity.disk.freeBytes)} GB free` },
    );
  }
  const age = relativeAge(node.lastSeenAt ?? undefined, now);
  facts.push({ label: "Last seen", value: age ? `${age} ago` : "Never" });
  return facts;
}

type ReadinessState = { status: "loading" } | { status: "failed" } | { status: "ready"; checks: readonly ReadinessCheck[] };

/**
 * The body of a paired computer's detail: its live readiness checks (87.2) and any reported issues with a way to
 * their fixes. A failed read says so with Retry; it never shows invented states.
 */
export function ComputeNodeDetailBody({ node, client }: { node: ComputeNode; client: Pick<ComputeNodesClient, "readiness"> }) {
  const [state, setState] = useState<ReadinessState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failing, setFailing] = useState(false);
  // One read at a time: a probe slower than the refresh interval lands instead of being aborted by the next tick.
  const inflight = useRef<AbortController | null>(null);
  const read = useCallback(() => {
    if (inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setBusy(true);
    client.readiness({ nodeId: node.id }, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setFailing(false);
        setState({ status: "ready", checks: result.checks });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[compute] node readiness unavailable", cause instanceof Error ? cause.name : "UnknownError");
        setFailing(true);
        // A blip after a good read keeps the last checks.
        setState((prev) => (prev.status === "ready" ? prev : { status: "failed" }));
      },
    ).finally(() => {
      if (inflight.current !== controller) return;
      inflight.current = null;
      setBusy(false);
    });
  }, [client, node.id]);
  useEffect(() => {
    read();
    return () => { inflight.current?.abort(); inflight.current = null; };
  }, [read, attempt]);
  // Skips while a read is in flight, backs off while failing, pauses while the page is hidden.
  useLiveRefresh(read, { intervalMs: READINESS_REFRESH_MS, busy, failing });

  return (
    <>
      {state.status === "ready" ? <ReadinessChecklist checks={state.checks} /> : null}
      {state.status === "loading" ? <p role="status" className="cx-meta">Checking readiness…</p> : null}
      {state.status === "failed" ? (
        <p className="cx-meta">
          Couldn't check readiness <Button tone="studio" variant="ghost" size="sm" onClick={() => { setState({ status: "loading" }); setAttempt((n) => n + 1); }}>Retry</Button>
        </p>
      ) : null}
      {node.issues.length > 0 ? (
        <section aria-label="Needs you" className="cx-card">
          {node.issues.map((issue) => <p key={issue.kind} className="cx-meta">{issue.message}</p>)}
          <Button tone="studio" variant="secondary" size="sm" onClick={() => studioHost.host.openSettings("computer-diagnostics")}>See fixes</Button>
        </section>
      ) : null}
    </>
  );
}
