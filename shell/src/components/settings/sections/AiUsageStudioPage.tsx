"use client";
import { WebChatUsageSettings } from "./ChatUsageSettings";
import { useCallback, useMemo } from "react";
import { useUser } from "@clerk/nextjs";
import { AiUsagePage, BudgetsPanel, createBudgetsClient } from "@matrix-os/ui/settings";
import { studioHost } from "@matrix-os/ui/studio";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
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
  // Usage reads the computer's live index without an owner; the owner only unlocks the export fallback,
  // so the page never waits (blank) on Clerk.
  return <StudioUsage owner={isLoaded ? user?.id ?? null : null} />;
}

function StudioUsage({ owner }: { owner: string | null }) {
  const loadOne = useShellUsageLoader(owner);
  const load = useCallback((_computer: { id: string }, signal: AbortSignal) => loadOne(signal), [loadOne]);
  const budgets = useMemo(() => {
    const base = getGatewayUrl();
    return createBudgetsClient((path, init) => fetch(`${base}${path}`, { ...init, credentials: "include", cache: "no-store" }));
  }, []);
  return (
    <div>
      {/* Start a task opens Chat (closing Settings); budgets and chat usage follow once there is usage (L6.6). */}
      <AiUsagePage computers={COMPUTERS} load={load}
        limits={<BudgetsPanel client={budgets} />}
        onStartTask={() => studioHost.host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: "__chat__" }, { title: "Chat" })}>
        <WebChatUsageSettings hideWhenUnavailable />
      </AiUsagePage>
    </div>
  );
}
