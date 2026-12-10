"use client";

import { useAuth } from "@clerk/nextjs";
import { createRabbitTemplateLinks } from "@matrix-os/client";
import type { ShareLinkSource } from "@matrix-os/ui/share";
import { useMemo } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { useHostedSettingsSession } from "../settings/sections/chat-defaults-session";

function useClerkRabbitTemplateLinksSource(): ShareLinkSource | null {
  const { userId, sessionId } = useAuth();
  const session = useHostedSettingsSession({ userId, sessionId });
  const origin = useBrowserOrigin();
  return useMemo(() => {
    if (!origin || !userId || !sessionId) return null;
    return {
      id: "rabbit-templates",
      kind: "rabbit_template",
      label: "Rabbit templates",
      ...createRabbitTemplateLinks({ origin, session }),
    };
  }, [origin, session, userId, sessionId]);
}

const useNoRabbitTemplateLinksSource = () => null;

// Self-hosted documents omit ClerkProvider. The runtime mode is fixed for the document.
export const useRabbitTemplateLinksSource: () => ShareLinkSource | null = isSelfHostedRuntime()
  ? useNoRabbitTemplateLinksSource
  : useClerkRabbitTemplateLinksSource;
