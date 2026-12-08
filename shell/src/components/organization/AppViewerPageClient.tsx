"use client";

import type { AppViewer } from "@matrix-os/contracts";
import { createFetchTeamTransport, createTeamClient, ViewerCard } from "@matrix-os/ui/team";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

export function AppViewerPageClient({ appRef }: { appRef: string }) {
  const router = useRouter();
  const client = useMemo(() => createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin })), []);
  const [viewer, setViewer] = useState<AppViewer | "loading" | "failed">("loading");

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- per-visit authorization read for one app ref; stale responses are dropped.
  useEffect(() => {
    let active = true;
    client.apps.viewer(appRef)
      .then((value) => { if (active) setViewer(value); })
      .catch((error: unknown) => {
        console.warn("[team] app viewer unavailable", error instanceof Error ? error.name : "UnknownError");
        if (active) setViewer("failed");
      });
    return () => { active = false; };
  }, [appRef, client]);

  return (
    <ViewerCard
      viewer={viewer}
      onOpen={(path) => router.push(path)}
      onRequest={(message) => client.apps.accessRequests.create(appRef, { level: "use", ...(message ? { message } : {}) })
        .then(() => true, (error: unknown) => {
          console.warn("[team] access request failed", error instanceof Error ? error.name : "UnknownError");
          return false;
        })}
    />
  );
}
