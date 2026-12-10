import type { KernelConversationContextProjection } from "@matrix-os/contracts";
import type { Project } from "../../stores/board";

export function projectContext(
  projectId: string | undefined,
  projects: readonly Project[],
  fallbackLabel?: string,
): KernelConversationContextProjection | null {
  if (!projectId) return null;
  const project = projects.find((candidate) => (
    candidate.id === projectId || candidate.slug === projectId
  ));
  return {
    projectId,
    // Never the raw id (proj_…): a generic label until the list has the name, or once it lost the project.
    projectName: project?.name ?? fallbackLabel ?? "Project",
    projectKind: project?.kind ?? "folder",
    ...(project?.repository ? { repositoryLabel: project.repository } : {}),
    status: project || fallbackLabel ? "ready" : "unavailable",
  };
}
