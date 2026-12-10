"use client";

import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { NewProjectDialog, useNewProjectRequestIds, type NewProjectComputer, type NewProjectResult, type TreeComputer } from "@matrix-os/ui/studio";
import { openWebTerminalInProject } from "@/components/studio/use-web-studio-terminals";
import { createWebProject, type WebNewProjectRequest } from "@/lib/web-new-project";

/**
 * Web Studio's New project (Figma L5.1/L5.2): clone or create on this computer, refresh the sidebar's projects, then
 * open a terminal in the new project's own workspace. A project whose terminal fails to open is still created.
 * Every sidebar computer is a chip; only this computer takes a project from the web, so a node computer's "+"
 * preselects that node and says where projects go.
 */
export function WebStudioNewProject({ computers, thisComputerId, computerId, onClose }: {
  computers: ReadonlyArray<Pick<TreeComputer, "id" | "label" | "kind" | "connection">>;
  thisComputerId: string;
  /** The computer whose "+" opened the dialog; defaults to this computer. */
  computerId?: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const requestId = useNewProjectRequestIds();

  const thisName = computers.find((computer) => computer.id === thisComputerId)?.label ?? "this computer";
  const chips: NewProjectComputer[] = computers.map((computer) => ({
    id: computer.id, name: computer.label, kind: computer.kind, connection: computer.connection,
    ...(computer.id === thisComputerId ? {} : { unavailable: `From the web, new projects go on ${thisName} for now.` }),
  }));

  const submit = async (target: string, request: WebNewProjectRequest): Promise<NewProjectResult> => {
    if (target !== thisComputerId) return { ok: false, message: `From the web, new projects go on ${thisName} for now.` };
    const result = await createWebProject(request);
    if (!result.ok) return result;
    void queryClient.invalidateQueries({ queryKey: ["web-studio-projects"] });
    const terminal = await openWebTerminalInProject(result.project);
    if (!terminal) toast.error(`Created ${result.project.slug}, but its terminal didn't open. Open it from the sidebar.`);
    return { ok: true };
  };

  return (
    <NewProjectDialog
      computers={chips}
      computerId={computerId ?? thisComputerId}
      onClose={onClose}
      onClone={({ url, computerId: target, worktreePerTask }) => submit(target, { kind: "clone", url, worktreePerTask, requestId: requestId("req_web_clone_", `clone\n${target}\n${url}\n${worktreePerTask}`) })}
      onCreate={({ name, computerId: target, folder, worktreePerTask }) => submit(target, { kind: "scratch", name, folder, worktreePerTask, requestId: requestId("req_web_project_", `create\n${target}\n${folder}\n${name}\n${worktreePerTask}`) })}
    />
  );
}
