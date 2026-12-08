"use client";
import { useCallback } from "react";
import { useUser } from "@clerk/nextjs";
import { AiUsagePage } from "@matrix-os/ui/settings";
import { getGatewayUrl } from "@/lib/gateway";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { useShellUsageLoader } from "./AiUsageSection";

// swarm-stub: computers.list from WS-2 (2773). Web reads only the computer it runs on until then.
const COMPUTERS = [{ id: "primary", label: "This computer" }] as const;

/** Web · AI usage on the Studio v2 page (spec 2792 LC-16, Figma 3g.2). */
export function AiUsageStudioPage() {
  // react-doctor-disable-next-line react-doctor/no-hydration-branch-on-browser-global -- same MATRIX_SELF_HOSTED read as AiUsageSection
  if (isSelfHostedRuntime()) return <StudioUsage owner={null} />;
  return <ClerkStudioUsage />;
}

function ClerkStudioUsage() {
  const { user, isLoaded } = useUser();
  if (!isLoaded) return null;
  return <StudioUsage owner={user?.id ?? null} />;
}

function StudioUsage({ owner }: { owner: string | null }) {
  const loadOne = useShellUsageLoader(owner);
  const load = useCallback((_computer: { id: string }, signal: AbortSignal) => loadOne(signal), [loadOne]);
  return <AiUsagePage key={JSON.stringify([owner, getGatewayUrl()])} computers={COMPUTERS} load={load} />;
}
