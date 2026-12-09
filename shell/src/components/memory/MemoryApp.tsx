"use client";

import { useState } from "react";
import { createMemoryClient, MemoryPage, useStudioV2Chat } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { webWs5Request } from "@/components/chat/web-ws5-chat-client";

/**
 * Standalone Memory surface on Web (spec 2783 R14.0) until WS-7's Brain Memory section and WS-3's Studio ⌘K host it.
 * Hidden unless `studio_v2` && `studio_v2_chat`; the gateway answers 503 when its own gate is off.
 */
export function MemoryApp() {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource);
  const [client] = useState(() => createMemoryClient(webWs5Request()));
  if (enabled === null) return <main className="h-dvh" aria-busy="true" />;
  if (!enabled) {
    return <main className="flex h-dvh items-center justify-center text-sm text-muted-foreground">Memory isn't available on this computer yet.</main>;
  }
  return <main className="mx-auto h-dvh max-w-3xl"><MemoryPage client={client} /></main>;
}
