"use client";

// Dialogs shared by every project row in one Projects rail placement: add,
// delete, and whole-project sharing (including "share after creating").
import type { ProjectShareAvailability } from "@matrix-os/ui";
import { useState, type ReactNode } from "react";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { WebAddProjectDialog, WebProjectDeleteDialog } from "./WebProjectDialogs";
import { useWebProjectShare, type WebProjectShare } from "./WebProjectShareProvider";
import type { WebProject, WebProjectsState } from "./web-projects";

export interface WebProjectManagement {
  sharing: WebProjectShare["sharing"];
  openAdd(): void;
  prepareSharing(): void;
  openDelete(project: WebProject): void;
  openShare(project: WebProject): void;
  dialogs: ReactNode;
}

export function useWebProjectManagement({ state, gatewayUrl, enabled, onProjectAdded, onProjectDeleted }: {
  state: WebProjectsState;
  gatewayUrl: string;
  enabled: boolean;
  onProjectAdded(project: WebProject): void;
  onProjectDeleted(project: WebProject): void;
}): WebProjectManagement {
  const { status } = useCollaborationOrganization();
  const { share, host } = useWebProjectShare(state.identity, gatewayUrl, enabled);
  const [addOpen, setAddOpen] = useState(false);
  // The target carries the rail identity so a former computer's project never stays targeted.
  const [deleteTarget, setDeleteTarget] = useState<{ identity: string; project: WebProject } | null>(null);
  const deleting = deleteTarget?.identity === state.identity ? deleteTarget.project : null;
  const shareAvailability: ProjectShareAvailability = status === "member" && !share.sharing ? "unavailable" : status;

  const dialogs = enabled ? <>
    <WebAddProjectDialog open={addOpen} gatewayUrl={gatewayUrl} scope={state.identity} projects={state.projects}
      shareAvailability={shareAvailability} onClose={() => setAddOpen(false)} onProjectAdded={onProjectAdded} onShareCreated={share.start} />
    {/* The list refreshes only after the gateway confirms; a focused project then drops out of focus with it. */}
    <WebProjectDeleteDialog project={deleting} gatewayUrl={gatewayUrl} onClose={() => setDeleteTarget(null)} onDeleted={onProjectDeleted} />
    {host}
  </> : null;

  return {
    sharing: share.sharing,
    openAdd: () => { share.prepare(); setAddOpen(true); },
    prepareSharing: share.prepare,
    openDelete: project => setDeleteTarget({ identity: state.identity, project }),
    openShare: share.start,
    dialogs,
  };
}
