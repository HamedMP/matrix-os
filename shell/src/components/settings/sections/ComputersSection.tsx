"use client";
import { useAuth } from "@clerk/nextjs";
import {
  OwnedComputersPanel,
  ownedComputersAvailability,
} from "@matrix-os/ui/owned-computers";
import { useMemo, useSyncExternalStore } from "react";
import { isSelfHostedRuntime, runtimeSubstrate } from "@/lib/self-host-mode";
import { announceComputersChanged } from "@/lib/computers-changed";

import { createOwnedComputersFetchTransport } from "@/lib/owned-computers-transport";

const subscribeRuntime = () => () => {};
const serverRuntime = () => null;
const readRuntime = () => ownedComputersAvailability({ selfHosted: isSelfHostedRuntime(), substrate: runtimeSubstrate() })
  + (isSelfHostedRuntime() ? ":self" : ":hosted");

function SectionFrame({ children }: { children: React.ReactNode }) {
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

export function ComputersSection() {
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
      <OwnedComputersPanel scope={JSON.stringify([userId, sessionId])} transport={transport} onChanged={announceComputersChanged} />
    </SectionFrame>
  );
}
