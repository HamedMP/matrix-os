"use client";
import { useAuth } from "@clerk/nextjs";
import {
  HostedComputerRow,
  OwnedComputersPanel,
  ownedComputersAvailability,
} from "@matrix-os/ui/owned-computers";
import { openComputer } from "@matrix-os/ui/studio";
import { useConnectionHealth } from "@/hooks/useConnectionHealth";
import { WEB_COMPUTER_ID } from "@/components/studio/WebComputersPage";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { isSelfHostedRuntime, runtimeSubstrate } from "@/lib/self-host-mode";
import { announceComputersChanged } from "@/lib/computers-changed";

import { createOwnedComputersFetchTransport } from "@/lib/owned-computers-transport";
import { COMPUTE_NODES_FLAG, ComputeNodesSettingsPanel } from "@matrix-os/ui/compute-onboarding";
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
  const isFlagOn = useShellFlagLookup();
  // Studio (Figma 3g.8): "Your computers" (Main computer + owned) leads; paired matrix-node machines follow until
  // they join that list. The Settings window keeps Figma 87.3's order.
  const nodes = <ComputeNodesSettingsPanel enabled={isFlagOn(COMPUTE_NODES_FLAG)} />;
  return (
    <StudioFrame.Provider value={studio}>
      {studio ? null : nodes}
      <ComputersContent />
      {studio ? nodes : null}
    </StudioFrame.Provider>
  );
}

function ComputersContent() {
  const runtime = useSyncExternalStore(subscribeRuntime, readRuntime, serverRuntime);
  if (runtime === null) return <SectionFrame><p className="text-sm">Checking connection…</p></SectionFrame>;
  if (runtime.startsWith("hosted-account")) {
    return <SectionFrame><p className="text-sm">Owned computers are managed from your hosted Matrix account.</p></SectionFrame>;
  }
  return runtime.endsWith(":self") ? <EnrolledComputers /> : <ManagedComputers />;
}

function EnrolledComputers() {
  const transport = useMemo(() => createOwnedComputersFetchTransport(null), []);
  return <SectionFrame><OwnedComputersPanel scope="enrolled-owned-computer" transport={transport} onChanged={announceComputersChanged} /></SectionFrame>;
}

function ManagedComputers() {
  const { userId, sessionId, getToken } = useAuth();
  const transport = useMemo(
    () => createOwnedComputersFetchTransport(async () => (userId ? getToken() : null)),
    [userId, getToken],
  );
  return (
    <SectionFrame>
      <OwnedComputersPanel scope={JSON.stringify([userId, sessionId])} transport={transport} onChanged={announceComputersChanged}
        leadingRow={<MainComputerRow />} />
    </SectionFrame>
  );
}

/** The hosted computer this shell runs on, from its live connection (WS-15: runtime inventory, not the owned list). */
function MainComputerRow() {
  const studio = useContext(StudioFrame);
  const state = useConnectionHealth((s) => s.state);
  const connection = state === "connected" ? "connected" : state === "disconnected" ? "offline" : "reconnecting";
  return <HostedComputerRow name="Main computer" detail="Matrix computer" connection={connection}
    onOpen={studio ? () => openComputer(WEB_COMPUTER_ID, "Main computer") : undefined} />;
}
