"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { NewProjectDialog, type NewProjectResult } from "@matrix-os/ui/studio";
import { openWebTerminalInProject } from "@/components/studio/use-web-studio-terminals";
import { createWebProject, type WebNewProjectRequest } from "@/lib/web-new-project";

/**
 * Web Studio's New project (Figma L5.1/L5.2): clone or create on this computer, refresh the sidebar's projects, then
 * open a terminal in the new project's own workspace. A project whose terminal fails to open is still created.
 */
export function WebStudioNewProject({ computerName, onClose }: { computerName: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  // One request id per dialog and mode, so a retried submit settles on the gateway's idempotent result.
  const [cloneRequestId] = useState(() => `req_web_clone_${crypto.randomUUID()}`);
  const [createRequestId] = useState(() => `req_web_project_${crypto.randomUUID()}`);

  const submit = async (request: WebNewProjectRequest): Promise<NewProjectResult> => {
    const result = await createWebProject(request);
    if (!result.ok) return result;
    void queryClient.invalidateQueries({ queryKey: ["web-studio-projects"] });
    const terminal = await openWebTerminalInProject(result.project);
    if (!terminal) toast.error(`Created ${result.project.slug}, but its terminal didn't open. Open it from the sidebar.`);
    return { ok: true };
  };

  return (
    <NewProjectDialog
      computer={{ name: computerName, kind: "matrix" }}
      onClose={onClose}
      onClone={({ url }) => submit({ kind: "clone", url, requestId: cloneRequestId })}
      onCreate={({ name }) => submit({ kind: "scratch", name, requestId: createRequestId })}
    />
  );
}
