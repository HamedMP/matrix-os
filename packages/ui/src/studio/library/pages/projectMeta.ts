export interface ProjectMeta {
  repo: string;
  title: string;
  path?: string;
  icon?: string;
  color?: string;
}

export function projectMeta(title: string, path?: string): ProjectMeta {
  return { repo: path?.split("/").filter(Boolean).at(-1) ?? title, title, path };
}

export const repoName = (project: ProjectMeta) => project.repo;

export function updateProject(project: ProjectMeta, appearance: Partial<Pick<ProjectMeta, "title" | "icon" | "color">>): ProjectMeta {
  return { ...project, ...appearance };
}
