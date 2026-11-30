"use client";

import { useEffect, useState } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { createShellCollaborationApi, releaseShellCollaborationApi } from "@/lib/collaboration";
import { createSharedWhiteboardQuery } from "@/lib/whiteboard-shared-query";
import { AppViewer } from "./AppViewer";

type Bridge = NonNullable<Parameters<typeof AppViewer>[0]["sharedWhiteboard"]>;

export function SharedWhiteboardViewer({ scopeId }: { scopeId: string }) {
  const origin = useBrowserOrigin();
  const [connection, setConnection] = useState<{ key: string; bridge: Bridge } | null>(null);
  useEffect(() => {
    if (!origin) return;
    const api = createShellCollaborationApi(origin);
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setConnection({ key: `${origin}/${scopeId}`, bridge: {
        query: createSharedWhiteboardQuery(scopeId, api.direct),
        subscribe: (refresh) => api.direct.subscribeEvents(scopeId, { onEvent: refresh, onUnavailable: refresh }),
      } });
    });
    return () => { active = false; releaseShellCollaborationApi(api); };
  }, [origin, scopeId]);

  if (connection?.key !== `${origin}/${scopeId}`) return <p role="status" className="p-8">Opening shared Whiteboard…</p>;
  return <AppViewer key={connection.key} path="matrix-app:whiteboard" sharedWhiteboard={connection.bridge} />;
}
