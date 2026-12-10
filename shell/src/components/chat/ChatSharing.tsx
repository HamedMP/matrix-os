"use client";

import { useEffect, useMemo, useState } from "react";
import { ChatSharingButton, TEAM_CHAT_SHARES_FLAG, useFeatureFlag, type TeamChatShareHost } from "@matrix-os/ui";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { getGatewayUrl } from "@/lib/gateway";
import { collaborationRuntimeFromSystemInfo } from "@/lib/collaboration";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { useOwnerCollaborationParticipant } from "@/lib/owner-collaboration-participant";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

/**
 * Chat's team Share… (spec 2789 §19 100.9, ENG-767): WS-11's picker for a standalone Chat, the project's access for
 * a project Chat. Enable after owner-authority proof (ENG-767); while false, Share… is today's snapshot Share.
 */
export const TEAM_CHAT_SHARE_ADAPTER_ENABLED = false;

export interface ChatSharingContext {
  title?: string;
  projectId?: string | null;
  projectName?: string | null;
}

export function ChatSharing({ chatId, chat, computerName, teamShareAdapterEnabled = TEAM_CHAT_SHARE_ADAPTER_ENABLED }: {
  chatId: string;
  chat?: ChatSharingContext;
  computerName?: string;
  teamShareAdapterEnabled?: boolean;
}) {
  const platformHost = useBrowserOrigin();
  if (!platformHost) return null;
  return <BrowserChatSharing chatId={chatId} platformHost={platformHost} chat={chat} computerName={computerName}
    teamShareAdapterEnabled={teamShareAdapterEnabled} />;
}

function BrowserChatSharing({ chatId, platformHost, chat, computerName, teamShareAdapterEnabled }: {
  chatId: string;
  platformHost: string;
  chat?: ChatSharingContext;
  computerName?: string;
  teamShareAdapterEnabled: boolean;
}) {
  const { status: organizationStatus, organizationId, organizationName } = useCollaborationOrganization();
  const verifiedOrganizationId = organizationStatus === "member" ? organizationId : null;
  const [runtime, setRuntime] = useState<{ handle: string | null; runtimeSlot: string; runtimeId: string | null }>({
    handle: null, runtimeSlot: "primary", runtimeId: null,
  });
  const gatewayUrl = getGatewayUrl();
  const api = useMemo(() => createChatSharingApi(gatewayUrl), [gatewayUrl]);
  const collaborationApi = useShellCollaborationApi(platformHost, organizationStatus !== "none") ?? undefined;
  // Only an enabled adapter reads the flag; with no PostHog the owner runtime's own gate decides.
  const [flags] = useState(() => (teamShareAdapterEnabled ? getShellFeatureFlagSource() : undefined));
  const teamChatShares = useFeatureFlag(flags, TEAM_CHAT_SHARES_FLAG);
  const owner = useOwnerCollaborationParticipant();
  useEffect(() => {
    let active = true;
    void api.get("/api/system/info").then((value) => {
      const { handle, runtimeSlot, runtimeId } = collaborationRuntimeFromSystemInfo(value);
      if (active) setRuntime({ handle, runtimeSlot, runtimeId });
    }).catch((failure: unknown) => {
      console.warn("[chat-share] runtime identity unavailable", failure instanceof Error ? failure.name : "UnknownError");
    });
    return () => { active = false; };
  }, [api]);
  const teamShare: TeamChatShareHost | undefined = teamShareAdapterEnabled && collaborationApi ? {
    enabled: teamChatShares === true,
    api: collaborationApi,
    runtimeId: runtime.runtimeId,
    organization: verifiedOrganizationId ? { id: verifiedOrganizationId, name: organizationName ?? null } : null,
    ownerActorId: owner?.actorId ?? null,
    chat: chat ?? {},
    computerName: computerName ?? null,
  } : undefined;
  return <ChatSharingButton key={verifiedOrganizationId ?? organizationStatus} api={api}
    chatId={chatId} handle={runtime.handle} runtimeSlot={runtime.runtimeSlot}
    platformHost={platformHost} copyText={(text) => navigator.clipboard.writeText(text)}
    legacyCollaboration={collaborationApi ? {
      api: collaborationApi,
      runtimeId: runtime.runtimeId,
      organizationId: verifiedOrganizationId,
    } : undefined}
    {...(teamShare ? { teamShare } : {})} />;
}

function createChatSharingApi(baseUrl: string) {
  const request = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, { method, headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error("ChatSharingUnavailable");
    return response.json();
  };
  return { baseUrl,
    get: async (path: string) => request(path),
    post: (path: string, body: unknown) => request(path, "POST", body),
    delete: (path: string) => request(path, "DELETE"),
  };
}
