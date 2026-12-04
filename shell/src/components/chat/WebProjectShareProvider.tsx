"use client";

// Owns whole-project sharing above the Chat rail's project/all-chats branches,
// so a share started from a project row, or right after creating a project,
// survives the rail switching to that project's page.
import { ProjectSharingHost, type ProjectSharingContext } from "@matrix-os/ui";
import { createContext, useContext, useState, type ReactNode } from "react";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { useWebProjectSharingContext } from "./web-project-sharing";

const SHARING_LAYERS = { popover: SHELL_Z_INDEX.popover };

export interface WebProjectShare {
  sharing: ProjectSharingContext | null;
  /** Resolves collaboration on first use instead of on every rail render. */
  prepare(): void;
  start(project: { id: string; name: string }): void;
}

const WebProjectShareContext = createContext<WebProjectShare | null>(null);

function useWebProjectShareState(identity: string, gatewayUrl: string, enabled: boolean): { share: WebProjectShare; host: ReactNode } {
  const [wanted, setWanted] = useState(false);
  const sharing = useWebProjectSharingContext(gatewayUrl, enabled && wanted);
  // The target carries the rail identity so a former computer's project never stays targeted.
  const [target, setTarget] = useState<{ identity: string; id: string; name: string; requestId: string } | null>(null);
  const current = target?.identity === identity ? target : null;
  const share: WebProjectShare = {
    sharing,
    prepare: () => setWanted(true),
    start: project => { setWanted(true); setTarget({ identity, id: project.id, name: project.name, requestId: crypto.randomUUID() }); },
  };
  const host = current && sharing ? <ProjectSharingHost key={current.requestId} sharing={sharing} projectId={current.id}
    projectName={current.name} layers={SHARING_LAYERS} startOnMount onClose={() => setTarget(null)} /> : null;
  return { share, host };
}

export function WebProjectShareProvider({ identity, gatewayUrl, enabled, children }: {
  identity: string; gatewayUrl: string; enabled: boolean; children: ReactNode;
}) {
  const { share, host } = useWebProjectShareState(identity, gatewayUrl, enabled);
  return <WebProjectShareContext.Provider value={share}>{children}{host}</WebProjectShareContext.Provider>;
}

/** The enclosing rail's sharing; a standalone Projects rail hosts its own. */
export function useWebProjectShare(identity: string, gatewayUrl: string, enabled: boolean): { share: WebProjectShare; host: ReactNode } {
  const provided = useContext(WebProjectShareContext);
  const local = useWebProjectShareState(identity, gatewayUrl, enabled && !provided);
  return provided ? { share: provided, host: null } : local;
}
