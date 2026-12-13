import { useState, type ComponentProps } from "react";
import { ChatSharingButton as SharedButton, TEAM_CHAT_SHARES_FLAG, type CollaborationApi } from "@matrix-os/ui";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useDesktopCollaborationApi } from "../collaboration/DesktopCollaborationOrganization";
import { useCollaborationRuntimeId } from "../collaboration/useCollaborationRuntime";
import { useDesktopOrganizations } from "../collaboration/useDesktopOrganizations";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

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

const TEAM_SHARE_LAYERS = { popover: DESKTOP_Z_INDEX.popover };

export function ChatSharingButton({ chat, computerName, teamShareAdapterEnabled = TEAM_CHAT_SHARE_ADAPTER_ENABLED, ...props }: {
  api: ApiClient;
  chatId: string;
  copyText: (value: string) => Promise<void>;
  chat?: ChatSharingContext;
  computerName?: string;
  teamShareAdapterEnabled?: boolean;
}) {
  const handle = useConnection((state) => state.handle);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const platformHost = useConnection((state) => state.platformHost);
  const organizationId = useConnection((state) => state.organizationId);
  const organizationStatus = useConnection((state) => state.organizationStatus);
  const verifiedOrganizationId = organizationStatus === "member" ? organizationId : null;
  const collaborationApi = useDesktopCollaborationApi(platformHost, organizationStatus !== "none");
  const runtimeId = useCollaborationRuntimeId(organizationStatus !== "none" ? props.api : null);
  const button = {
    ...props,
    handle, runtimeSlot,
    platformHost: import.meta.env.VITE_CHAT_SHARE_ORIGIN || platformHost,
    legacyCollaboration: collaborationApi ? {
      api: collaborationApi,
      runtimeId,
      organizationId: verifiedOrganizationId,
    } : undefined,
  };
  return teamShareAdapterEnabled && collaborationApi
    ? <DesktopTeamChatSharing key={verifiedOrganizationId ?? organizationStatus} button={button} api={collaborationApi}
      runtimeId={runtimeId} organizationId={verifiedOrganizationId} chat={chat ?? {}} computerName={computerName ?? null} />
    : <SharedButton key={verifiedOrganizationId ?? organizationStatus} {...button} />;
}

/** Mounted only while the adapter is enabled, so the disabled default reads no flag and no organization listing. */
function DesktopTeamChatSharing({ button, api, runtimeId, organizationId, chat, computerName }: {
  button: ComponentProps<typeof SharedButton>;
  api: CollaborationApi;
  runtimeId: string | null;
  organizationId: string | null;
  chat: ChatSharingContext;
  computerName: string | null;
}) {
  // With no PostHog the owner runtime's own gate decides.
  const [flags] = useState(createDesktopFeatureFlagSource);
  const teamChatShares = useFeatureFlag(flags, TEAM_CHAT_SHARES_FLAG);
  const ownerActorId = useConnection((state) => state.userId);
  const listing = useDesktopOrganizations();
  const organizationName = listing.state === "loaded"
    ? listing.organizations.find((candidate) => candidate.organizationId === organizationId)?.name ?? null
    : null;
  return <SharedButton {...button} teamShare={{
    enabled: teamChatShares === true,
    api,
    runtimeId,
    organization: organizationId ? { id: organizationId, name: organizationName } : null,
    ownerActorId,
    chat,
    computerName,
    layers: TEAM_SHARE_LAYERS,
  }} />;
}
