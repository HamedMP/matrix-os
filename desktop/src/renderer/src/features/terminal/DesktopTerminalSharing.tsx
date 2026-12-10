import { LegacyTerminalAccessButton, StudioTerminalShareButton } from "@matrix-os/ui";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useConnection } from "../../stores/connection";
import { DesktopCollaborationOrganization, useDesktopCollaborationApi } from "../collaboration/DesktopCollaborationOrganization";
import { useCollaborationRuntimeId } from "../collaboration/useCollaborationRuntime";

export function StudioDesktopTerminalSharing({ terminalId, version, name, computerName }: {
  terminalId: string;
  version: string;
  name: string;
  computerName: string;
}) {
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const actorId = useConnection((state) => state.userId);
  const organizationId = useConnection((state) => state.organizationId);
  const status = useConnection((state) => state.organizationStatus);
  const ownerEntry = useTerminalAgentEvents((state) => state.team?.[terminalId]);
  const enabled = status === "member" && Boolean(actorId && organizationId);
  const collaborationApi = useDesktopCollaborationApi(platformHost, enabled, JSON.stringify([platformHost, actorId, organizationId]));
  const runtimeId = useCollaborationRuntimeId(enabled ? api : null);
  if (!collaborationApi || !enabled || !runtimeId || !actorId || !organizationId) return null;
  return <StudioTerminalShareButton api={collaborationApi} actorId={actorId} organizationId={organizationId} ownerEntry={ownerEntry}
    resource={{ kind: "terminal", id: terminalId, version, runtimeId, name, computerName }} />;
}

export function DesktopTerminalSharing({ terminalId }: { terminalId: string }) {
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const organizationStatus = useConnection((state) => state.organizationStatus);
  const collaborationApi = useDesktopCollaborationApi(platformHost, organizationStatus !== "none");
  const runtimeId = useCollaborationRuntimeId(organizationStatus !== "none" ? api : null);
  return collaborationApi && runtimeId
    ? <DesktopCollaborationOrganization>{(organizationId) => <LegacyTerminalAccessButton api={collaborationApi}
      runtimeId={runtimeId} organizationId={organizationId} terminalId={terminalId} />}</DesktopCollaborationOrganization>
    : null;
}
