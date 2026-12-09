"use client";
import { useAuth } from "@clerk/nextjs";
import type { OwnedComputerSummary } from "@matrix-os/contracts";
import {
  ComputerDefaultsCard,
  HostedComputerRow,
  OwnedComputersPanel,
  createComputerDefaultsClient,
  defaultComputerChoices,
  ownedComputersAvailability,
  usePrimaryComputer,
  type HostedRegion,
} from "@matrix-os/ui/owned-computers";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { openComputer, studioHost } from "@matrix-os/ui/studio";
import { useConnectionHealth } from "@/hooks/useConnectionHealth";
import { WEB_COMPUTER_ID } from "@/components/studio/WebComputersPage";
import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { isSelfHostedRuntime, runtimeSubstrate } from "@/lib/self-host-mode";
import { announceComputersChanged } from "@/lib/computers-changed";

import { createOwnedComputersFetchTransport } from "@/lib/owned-computers-transport";
import { ADD_COMPUTER_TITLE, COMPUTE_NODES_FLAG, ComputeNodeDetailPanel, addComputerTabRef, computeNodesClient, useComputeNodeRows } from "@matrix-os/ui/compute-onboarding";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";

const subscribeRuntime = () => () => {};
const serverRuntime = () => null;
const readRuntime = () => ownedComputersAvailability({ selfHosted: isSelfHostedRuntime(), substrate: runtimeSubstrate() })
  + (isSelfHostedRuntime() ? ":self" : ":hosted");

function SectionFrame({ children }: { children: React.ReactNode }) {
  // Studio Settings (Figma 3g.8): the breadcrumb names the page and the 720 column frames it.
  if (useContext(StudioFrame)) return <div>{children}</div>;
  return (
    <div className="mx-auto w-full max-w-2xl p-5 sm:p-8">
      <h2 className="hidden text-xl font-semibold md:block">Computers</h2>
      <p className="mb-6 mt-2 text-sm text-muted-foreground">
        Connect your own laptop or server and use it from Matrix like a hosted computer.
      </p>
      {children}
    </div>
  );
}

const StudioFrame = createContext(false);

/** `studio`: rendered as a Studio Settings page (Figma 3g.8) instead of the Settings window. */
export function ComputersSection({ studio = false }: { studio?: boolean } = {}) {
  return <StudioFrame.Provider value={studio}><ComputersContent /></StudioFrame.Provider>;
}

function ComputersContent() {
  const runtime = useSyncExternalStore(subscribeRuntime, readRuntime, serverRuntime);
  if (runtime === null) return <SectionFrame><p className="text-sm">Checking connection…</p></SectionFrame>;
  if (runtime.startsWith("hosted-account")) {
    return <SectionFrame><p className="text-sm">Owned computers are managed from your hosted Matrix account.</p></SectionFrame>;
  }
  return runtime.endsWith(":self") ? <EnrolledComputers /> : <ManagedComputers />;
}

/** Figma 3g.8: paired matrix-node machines are rows of the same "Your computers" card; a row's chevron opens its detail. */
function useNodeRows() {
  const isFlagOn = useShellFlagLookup();
  return useComputeNodeRows({ enabled: isFlagOn(COMPUTE_NODES_FLAG), withDetail: true });
}

/** The open node's detail in place of the list (Figma 3g.8 chevron); Back or a removal returns to the list. */
function NodeDetail({ nodes }: { nodes: ReturnType<typeof useNodeRows> }) {
  if (!nodes.selected) return null;
  return (
    <SectionFrame>
      <ComputeNodeDetailPanel key={nodes.selected.id} node={nodes.selected} at={nodes.at} client={computeNodesClient()}
        onBack={nodes.closeDetail} onRemoved={() => { nodes.closeDetail(); nodes.refresh(); }} />
    </SectionFrame>
  );
}

/** Add › Pair with matrix-node opens the Add a computer tab (Studio only; the window keeps its own page). */
function usePairNode() {
  const isFlagOn = useShellFlagLookup();
  const studio = useContext(StudioFrame);
  return studio && isFlagOn(COMPUTE_NODES_FLAG)
    ? () => studioHost.host.openTab(addComputerTabRef(), { title: ADD_COMPUTER_TITLE })
    : undefined;
}

function EnrolledComputers() {
  const transport = useMemo(() => createOwnedComputersFetchTransport(null), []);
  const nodes = useNodeRows();
  const onPairNode = usePairNode();
  if (nodes.selected) return <NodeDetail nodes={nodes} />;
  return <SectionFrame><OwnedComputersPanel scope="enrolled-owned-computer" transport={transport} onChanged={announceComputersChanged} trailingRows={nodes.rows} onPairNode={onPairNode} /></SectionFrame>;
}

function ManagedComputers() {
  const { userId, sessionId, getToken } = useAuth();
  const nodes = useNodeRows();
  const onPairNode = usePairNode();
  const transport = useMemo(
    () => createOwnedComputersFetchTransport(async () => (userId ? getToken() : null)),
    [userId, getToken],
  );
  const [owned, setOwned] = useState<readonly OwnedComputerSummary[]>([]);
  const choices = useMemo(() => defaultComputerChoices(owned, nodes.nodes), [owned, nodes.nodes]);
  // The owner's Main computer from the authorized inventory: its region for the row, its gateway for Defaults.
  const primary = usePrimaryComputer(listComputersWithRegion);
  const mainGateway = primary.status === "ready" ? primary.gatewayPath : null;
  const defaults = useMemo(() => mainGateway === null ? null
    : createComputerDefaultsClient((path, init) => fetch(`${window.location.origin}${mainGateway}${path}`, {
      ...init, credentials: "same-origin", redirect: "error", cache: "no-store", signal: init.signal ?? AbortSignal.timeout(10_000),
    })), [mainGateway]);
  if (nodes.selected) return <NodeDetail nodes={nodes} />;
  return (
    <SectionFrame>
      <OwnedComputersPanel scope={JSON.stringify([userId, sessionId])} transport={transport} onChanged={announceComputersChanged}
        leadingRow={<MainComputerRow region={primary.status === "ready" ? primary.region : null} />} trailingRows={nodes.rows}
        onPairNode={onPairNode} onLoaded={setOwned} />
      {/* Figma 3g.8 Defaults on the owner's Main gateway (WS-15 616f386946), never the shell's current /vm path, which
          can be a preview or a second computer: unavailable when Main can't be resolved. */}
      {primary.status === "loading" ? null : defaults
        ? <ComputerDefaultsCard key={mainGateway} computers={choices} load={defaults.load} save={defaults.save} />
        : <ComputerDefaultsCard computers={choices} load={rejectDefaults} save={rejectDefaults} unavailable />}
    </SectionFrame>
  );
}

const rejectDefaults = async (): Promise<never> => { throw new Error("Main computer unavailable"); };

// Stable for usePrimaryComputer's effect: one inventory read per mount.
const listComputersWithRegion = (input: { includeHostedRegion: true }, options: { signal: AbortSignal }) =>
  getShellMatrixClient().computers.list(input, options);

/** The hosted computer this shell runs on, from its live connection (WS-15: runtime inventory, not the owned list). */
function MainComputerRow({ region }: { region: HostedRegion | null }) {
  const studio = useContext(StudioFrame);
  const state = useConnectionHealth((s) => s.state);
  const connection = state === "connected" ? "connected" : state === "disconnected" ? "offline" : "reconnecting";
  // Figma 3g.8 "Matrix computer · eu-central": the verified zone only, never inferred.
  return <HostedComputerRow name="Main computer" detail={region ? `Matrix computer · ${region}` : "Matrix computer"} connection={connection}
    onOpen={studio ? () => openComputer(WEB_COMPUTER_ID, "Main computer") : undefined} />;
}
