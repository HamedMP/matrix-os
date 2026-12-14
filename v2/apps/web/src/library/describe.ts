import { computersIn, projectsIn, type WorldSnapshot } from "@mos/client";
import type { Project, SessionStatus, Space } from "@mos/contracts";
import type { Count } from "@mos/ui/components/directory-list";

import { plural } from "../labels";

export const projectSummary = (world: WorldSnapshot, project: Project) => {
  const [first, ...rest] = project.locations;
  if (!first || rest.length > 0)
    return plural(new Set(project.locations.map((location) => location.computerId)).size, "computer");
  const computer = world.computers.find((candidate) => candidate.id === first.computerId);
  return [computer?.name, first.path, first.branch].filter(Boolean).join(" · ");
};

export const spaceSummary = (world: WorldSnapshot, space: Space) =>
  `${plural(projectsIn(world, space).length, "project")} · ${plural(computersIn(world, space).length, "computer")}`;

export const projectCheckouts = (world: WorldSnapshot, project: Project) => {
  const names = project.locations.map(
    (location) => world.computers.find((computer) => computer.id === location.computerId)?.name,
  );
  return [...new Set(names.filter(Boolean))].join(", ") || "No available computers";
};

export const spaceProjects = (world: WorldSnapshot, space: Space) =>
  projectsIn(world, space)
    .map((project) => project.name)
    .join(", ") || "No projects yet";

export const sessionCounts = (
  sessions: readonly { readonly status: SessionStatus }[],
  noun: "session" | "tab",
): readonly [Count, Count, Count] => [
  { value: sessions.length, label: `${noun}s` },
  { value: sessions.filter((session) => session.status === "working").length, label: "working", status: "working" },
  {
    value: sessions.filter((session) => session.status === "needs-you").length,
    label: "need you",
    status: "needs-you",
  },
];

export const matches = (name: string, query: string) => name.toLowerCase().includes(query.trim().toLowerCase());
