"use client";

import { CollaborationDiscoveryResponseSchema } from "@matrix-os/contracts";
import { subscribeCollaborationDiscoveryChanged } from "@matrix-os/ui";
import { useCallback, useEffect, useState } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { collaborationRuntimeFromSystemInfo } from "@/lib/collaboration";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { getGatewayUrl } from "@/lib/gateway";
import { MessageSquareIcon } from "@/lib/hugeicons";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";

export function SharedWithMeNav({ active, onOpen }: { active: boolean; onOpen(): void }) {
  const origin = useBrowserOrigin();
  const { status: organizationStatus } = useCollaborationOrganization();
  const [collaborationEnabled, setCollaborationEnabled] = useState(false);
  const api = useShellCollaborationApi(origin, collaborationEnabled && organizationStatus !== "none");
  const [pending, setPending] = useState(0);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the capability belongs to the currently routed VPS; this bounded, cancellable runtime probe cannot be resolved by the platform-rendered shell or shared across explicit VM routes.
  useEffect(() => {
    if (organizationStatus === "none") return;
    let current = true;
    void fetch(`${getGatewayUrl()}/api/system/info`, { signal: AbortSignal.timeout(10_000) })
      .then(async (response) => {
        if (!response.ok) throw new Error("CollaborationCapabilityUnavailable");
        const runtime = collaborationRuntimeFromSystemInfo(await response.json());
        if (current) setCollaborationEnabled(runtime.collaborationEnabled);
      })
      .catch((failure: unknown) => {
        console.warn("[collaboration-discovery] capability unavailable", failure instanceof Error ? failure.name : "UnknownError");
        if (current) setCollaborationEnabled(false);
      });
    return () => { current = false; };
  }, [organizationStatus]);
  const loadPendingCount = useCallback(async () => {
    if (!api) return null;
    const page = CollaborationDiscoveryResponseSchema.parse(await api.get("/api/collaboration/inbox?limit=100"));
    return page.items.filter((item) => item.status === "invited").length;
  }, [api]);
  useEffect(() => {
    if (!api) return;
    let current = true;
    const load = () => void loadPendingCount().then((count) => {
      if (current && count !== null) setPending(count);
    }).catch((failure: unknown) => {
        console.warn("[collaboration-discovery] navigation unavailable", failure instanceof Error ? failure.name : "UnknownError");
        if (current) setPending(0);
      });
    load();
    const unsubscribe = subscribeCollaborationDiscoveryChanged(load);
    return () => { current = false; unsubscribe(); };
  }, [api, loadPendingCount]);
  if (organizationStatus === "none" || !api) return null;
  return <SharedWithMeRow active={active} pending={pending} onOpen={onOpen} />;
}

export function SharedWithMeRow({ active, pending, onOpen }: { active: boolean; pending: number; onOpen(): void }) {
  return <button type="button" aria-current={active ? "page" : undefined} onClick={onOpen}
    className="mx-2 mb-1 flex min-h-10 w-[calc(100%-1rem)] items-center gap-2.5 rounded-lg px-2.5 text-left text-sm hover:bg-accent aria-[current=page]:bg-accent">
    <MessageSquareIcon className="size-[15px] shrink-0 text-muted-foreground" aria-hidden="true" />
    <span className="min-w-0 flex-1 truncate">Shared with me</span>
    {pending > 0 ? <span aria-label={`${pending} pending invitation${pending === 1 ? "" : "s"}`}
      className="min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[10px] font-semibold text-primary-foreground">
      {pending > 99 ? "99+" : pending}
    </span> : null}
  </button>;
}
