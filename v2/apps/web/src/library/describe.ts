import { computersIn, projectsIn, type WorldSnapshot } from "@mos/client";
import type { Project, Space } from "@mos/contracts";

import { plural } from "../labels";

export const projectSummary = (world: WorldSnapshot, project: Project) => {
  const [first, ...rest] = project.locations;
  if (!first || rest.length > 0) return `${plural(project.locations.length, "computer")}`;
  const computer = world.computers.find((candidate) => candidate.id === first.computerId);
  return [computer?.name, first.path, first.branch].filter(Boolean).join(" · ");
};

export const spaceSummary = (world: WorldSnapshot, space: Space) =>
  `${plural(projectsIn(world, space).length, "project")} · ${plural(computersIn(world, space).length, "computer")}`;

export const matches = (name: string, query: string) => name.toLowerCase().includes(query.trim().toLowerCase());
