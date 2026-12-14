import type { WorldSnapshot } from "@mos/client";
import type { ProjectId, SpaceId } from "@mos/contracts";

import { plural } from "../labels";

export type DeleteTarget =
  | { readonly kind: "project"; readonly id: ProjectId }
  | { readonly kind: "space"; readonly id: SpaceId };

export type Removal = { readonly target: DeleteTarget; readonly name: string; readonly consequence: string };

const projectConsequence = (spaces: number, sessions: number) =>
  [
    spaces === 0
      ? "Matrix forgets this project."
      : `Matrix forgets this project and removes it from ${plural(spaces, "Space")}.`,
    "Its folders and files stay on your computers.",
    sessions === 0 ? "" : sessions === 1 ? "Its session keeps running." : `Its ${sessions} sessions keep running.`,
  ]
    .filter(Boolean)
    .join(" ");

const spaceConsequence = (tabs: number, projects: number) => {
  if (tabs === 0 && projects === 0) return "The Space is empty, so nothing else changes.";
  const kept = [
    tabs === 0 ? "" : tabs === 1 ? "its tab stays open" : `its ${tabs} tabs stay open`,
    projects === 0 ? "" : projects === 1 ? "its project is not deleted" : `its ${projects} projects are not deleted`,
  ].filter(Boolean);
  const sentence = kept.join(" and ");
  return `Only the Space goes away: ${sentence}.`;
};

export const removalFor = (world: WorldSnapshot, target: DeleteTarget): Removal | undefined => {
  if (target.kind === "project") {
    const project = world.projects.find((candidate) => candidate.id === target.id);
    if (!project) return undefined;
    const spaces = world.spaces.filter((space) => space.projectIds.includes(project.id)).length;
    const sessions = world.sessions.filter((session) => session.projectId === project.id).length;
    return { target, name: project.name, consequence: projectConsequence(spaces, sessions) };
  }
  const space = world.spaces.find((candidate) => candidate.id === target.id);
  if (!space) return undefined;
  return { target, name: space.name, consequence: spaceConsequence(space.sessionIds.length, space.projectIds.length) };
};
