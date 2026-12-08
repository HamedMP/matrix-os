"use client";

import { createFetchTeamTransport, createTeamClient, useAppViewer, ViewerCard } from "@matrix-os/ui/team";
import { useRouter } from "next/navigation";
import { useMemo } from "react";

export function AppViewerPageClient({ appRef }: { appRef: string }) {
  const router = useRouter();
  const client = useMemo(() => createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin })), []);
  const { viewer, request } = useAppViewer(client, appRef);
  return <ViewerCard viewer={viewer} onOpen={(path) => router.push(path)} onRequest={request} />;
}
