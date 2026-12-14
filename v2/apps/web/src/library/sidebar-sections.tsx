import { sessionsIn } from "@mos/client";
import { ContextMenu } from "@mos/ui/components/context-menu";
import { IconButton } from "@mos/ui/components/icon-button";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { useCurrentPlace } from "../keyboard/navigation";
import { useWorld } from "../world";
import type { EditTarget } from "./edit-sheet";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import type { DeleteTarget } from "./removal";

type SectionProps = { readonly expanded: boolean; readonly onToggle: () => void };

type SectionActionsProps = {
  readonly noun: string;
  readonly all: "/projects" | "/spaces";
  readonly onCreate: (anchor: Element) => void;
};

const SectionActions = ({ noun, all, onCreate }: SectionActionsProps) => {
  const router = useRouter();
  const create = useRef<HTMLSpanElement>(null);
  return (
    <span className="flex items-center gap-1">
      <IconButton
        size="sm"
        label={`All ${noun}s`}
        icon={<ArrowUpRight />}
        onClick={() => void router.navigate({ to: all })}
      />
      <span ref={create} className="flex">
        <IconButton
          size="sm"
          label={`New ${noun}`}
          icon={<Plus />}
          onClick={() => {
            if (create.current) onCreate(create.current);
          }}
        />
      </span>
    </span>
  );
};

type EditableProps = {
  readonly edit: EditTarget;
  readonly remove: DeleteTarget;
  readonly actions: ReturnType<typeof useLibraryActions>;
  readonly children: ReactNode;
};

const Editable = ({ edit, remove, actions, children }: EditableProps) => (
  <ContextMenu
    actions={[
      {
        id: "edit",
        label: "Edit…",
        icon: <Pencil />,
        onSelect: (row) => actions.edit(edit, row, { side: "right", align: "start" }),
      },
      { id: "delete", label: "Delete…", icon: <Trash2 />, tone: "danger", onSelect: () => actions.remove(remove) },
    ]}
  >
    {children}
  </ContextMenu>
);

export const ProjectsSection = ({ expanded, onToggle }: SectionProps) => {
  const world = useWorld();
  const router = useRouter();
  const current = useCurrentPlace();
  const actions = useLibraryActions();
  return (
    <>
      <SectionHeader
        label="Projects"
        hint="⌥P"
        count={world.projects.length}
        expanded={expanded}
        onToggle={onToggle}
        actions={
          <SectionActions
            noun="project"
            all="/projects"
            onCreate={() => void router.navigate({ to: "/projects/new" })}
          />
        }
      />
      {expanded && world.projects.length === 0 ? (
        <SidebarRow icon={<Plus />} label="New project" render={<Link to="/projects/new" />} />
      ) : null}
      {expanded
        ? world.projects.map((project) => {
            const count = sessionsIn(world, project).length;
            return (
              <Editable
                key={project.id}
                edit={{ kind: "project", id: project.id }}
                remove={{ kind: "project", id: project.id }}
                actions={actions}
              >
                <SidebarRow
                  icon={libraryIcon(project)}
                  label={project.name}
                  selected={current?.kind === "project" && current.projectId === project.id}
                  render={<Link to="/projects/$projectId" params={{ projectId: project.id }} />}
                  {...(count > 0 ? { meta: count } : {})}
                />
              </Editable>
            );
          })
        : null}
      {actions.ui}
    </>
  );
};

export const SpacesSection = ({ expanded, onToggle }: SectionProps) => {
  const world = useWorld();
  const current = useCurrentPlace();
  const actions = useLibraryActions();
  const createSpace = (anchor: Element) =>
    actions.edit({ kind: "new-space" }, anchor, { side: "right", align: "start" });
  return (
    <>
      <SectionHeader
        label="Spaces"
        hint="⌥S"
        count={world.spaces.length}
        expanded={expanded}
        onToggle={onToggle}
        actions={<SectionActions noun="Space" all="/spaces" onCreate={createSpace} />}
      />
      {expanded && world.spaces.length === 0 ? (
        <SidebarRow icon={<Plus />} label="New Space" onClick={(event) => createSpace(event.currentTarget)} />
      ) : null}
      {expanded
        ? world.spaces.map((space) => (
            <Editable
              key={space.id}
              edit={{ kind: "space", id: space.id }}
              remove={{ kind: "space", id: space.id }}
              actions={actions}
            >
              <SidebarRow
                icon={libraryIcon(space)}
                label={space.name}
                selected={current?.kind === "space" && current.spaceId === space.id}
                render={<Link to="/spaces/$spaceId" params={{ spaceId: space.id }} />}
                {...(space.sessionIds.length > 0 ? { meta: space.sessionIds.length } : {})}
              />
            </Editable>
          ))
        : null}
      {actions.ui}
    </>
  );
};
