import { sessionsIn } from "@mos/client";
import { IconButton } from "@mos/ui/components/icon-button";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRight, Plus } from "lucide-react";

import { useCurrentPlace } from "../keyboard/navigation";
import { useWorld } from "../world";
import { libraryIcon } from "./icons";

type SectionProps = { readonly expanded: boolean; readonly onToggle: () => void };

const SectionActions = ({
  noun,
  all,
  create,
}: {
  noun: string;
  all: "/projects" | "/spaces";
  create: "/projects/new" | "/spaces/new";
}) => {
  const router = useRouter();
  return (
    <span className="flex items-center gap-1">
      <IconButton
        size="sm"
        label={`All ${noun}s`}
        icon={<ArrowUpRight />}
        onClick={() => void router.navigate({ to: all })}
      />
      <IconButton
        size="sm"
        label={`New ${noun}`}
        icon={<Plus />}
        onClick={() => void router.navigate({ to: create })}
      />
    </span>
  );
};

export const ProjectsSection = ({ expanded, onToggle }: SectionProps) => {
  const world = useWorld();
  const current = useCurrentPlace();
  return (
    <>
      <SectionHeader
        label="Projects"
        count={world.projects.length}
        expanded={expanded}
        onToggle={onToggle}
        actions={<SectionActions noun="project" all="/projects" create="/projects/new" />}
      />
      {expanded && world.projects.length === 0 ? (
        <SidebarRow icon={<Plus />} label="New project" render={<Link to="/projects/new" />} />
      ) : null}
      {expanded
        ? world.projects.map((project) => {
            const count = sessionsIn(world, project).length;
            return (
              <SidebarRow
                key={project.id}
                icon={libraryIcon(project)}
                label={project.name}
                selected={current?.kind === "project" && current.projectId === project.id}
                render={<Link to="/projects/$projectId" params={{ projectId: project.id }} />}
                {...(count > 0 ? { meta: count } : {})}
              />
            );
          })
        : null}
    </>
  );
};

export const SpacesSection = ({ expanded, onToggle }: SectionProps) => {
  const world = useWorld();
  const current = useCurrentPlace();
  return (
    <>
      <SectionHeader
        label="Spaces"
        count={world.spaces.length}
        expanded={expanded}
        onToggle={onToggle}
        actions={<SectionActions noun="Space" all="/spaces" create="/spaces/new" />}
      />
      {expanded && world.spaces.length === 0 ? (
        <SidebarRow icon={<Plus />} label="New Space" render={<Link to="/spaces/new" />} />
      ) : null}
      {expanded
        ? world.spaces.map((space) => (
            <SidebarRow
              key={space.id}
              icon={libraryIcon(space)}
              label={space.name}
              selected={current?.kind === "space" && current.spaceId === space.id}
              render={<Link to="/spaces/$spaceId" params={{ spaceId: space.id }} />}
              {...(space.sessionIds.length > 0 ? { meta: space.sessionIds.length } : {})}
            />
          ))
        : null}
    </>
  );
};
