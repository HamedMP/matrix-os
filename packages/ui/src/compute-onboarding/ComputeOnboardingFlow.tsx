import { useEffect, useRef, useState } from "react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { PendingEnrollment } from "@matrix-os/contracts/compute-nodes";
import { AddComputerView } from "./AddComputerView.js";
import { ComputeNodesList } from "./ComputeNodesList.js";
import { FixIssuesView, type HostIssueAction } from "./FixIssuesView.js";
import { PairingPanel, type ImportHint } from "./PairingPanel.js";

export type ComputeStep = "add" | "computers" | "issues";
type View = { step: ComputeStep; initialTransport?: "ssh" } | { step: "pair"; pending: PendingEnrollment };

const CRUMBS: Record<ComputeStep | "pair", readonly string[]> = {
  add: ["Computers", "Add"], pair: ["Computers", "Pair"], computers: ["Computers"], issues: ["Computers", "Diagnostics"],
};

export interface ComputeOnboardingFlowProps {
  client: ComputeNodesClient;
  initial?: ComputeStep;
  /** Hosts with their own breadcrumb (the Settings frame) hide ours. */
  /** "after-entry": no trail on the Add step (a host frame already names it), a trail on the steps after it. */
  showCrumbs?: boolean | "after-entry";
  /** Replaces the trail's "Computers" with the host page's name (Settings › Add a computer). */
  trailBase?: string;
  /** Where the computer list lives instead of this flow (Settings › Computers); every way to the list goes there. */
  onComputers?: () => void;
  /** Prefix for our breadcrumb, e.g. ["Settings"]. */
  crumbRoot?: readonly string[];
  loadImportHint?: (nodeId: string, signal: AbortSignal) => Promise<ImportHint | null>;
  onHostAction?: (nodeId: string, action: HostIssueAction) => void;
  embedded?: boolean;
}

/**
 * Section 87.1-87.4 as one flow: Add a computer → Pairing (approve + readiness) → Computers → Diagnostics.
 * WS-3 mounts this for the Computers sidebar `+` (`initial="add"`) and the first-run step.
 */
export function ComputeOnboardingFlow({ client, initial = "add", showCrumbs = true, crumbRoot = [], trailBase, onComputers, loadImportHint, onHostAction, embedded }: ComputeOnboardingFlowProps) {
  const [view, setView] = useState<View>({ step: onComputers && initial === "computers" ? "add" : initial });
  const trail = showCrumbs === "after-entry" ? view.step !== "add" : showCrumbs;
  const steps = trailBase ? [trailBase, ...CRUMBS[view.step].slice(1)] : CRUMBS[view.step];
  const crumbs = trail ? [...crumbRoot, ...steps] : undefined;
  const go = (step: ComputeStep) => (step === "computers" && onComputers ? onComputers() : setView({ step }));
  // A link straight to the list opens it where it lives: once, decided at mount.
  const [redirect] = useState(() => Boolean(onComputers) && initial === "computers");
  const latestOnComputers = useRef(onComputers);
  useEffect(() => { latestOnComputers.current = onComputers; });
  useEffect(() => { if (redirect) latestOnComputers.current?.(); }, [redirect]);
  // Render nothing while the host moves to the list, so the Add step never flashes.
  if (redirect) return null;

  if (view.step === "pair") {
    return <PairingPanel key={view.pending.userCode + view.pending.fingerprint} client={client} pending={view.pending} crumbs={crumbs} embedded={embedded} loadImportHint={loadImportHint}
      onBack={() => go("add")} onStartSsh={() => setView({ step: "add", initialTransport: "ssh" })} onDone={() => go("computers")} onFixes={() => go("issues")} />;
  }
  if (view.step === "computers") return <ComputeNodesList client={client} crumbs={crumbs} embedded={embedded} onAdd={() => go("add")} onFix={() => go("issues")} />;
  if (view.step === "issues") return <FixIssuesView client={client} crumbs={crumbs} embedded={embedded} onHostAction={onHostAction} onBack={() => go("computers")} />;
  return <AddComputerView client={client} initialTransport={view.initialTransport} crumbs={crumbs} embedded={embedded} onComputers={() => go("computers")} onPending={(pending) => setView({ step: "pair", pending })} />;
}
