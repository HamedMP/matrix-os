import { isLiveSpaceId } from "@mos/client";
import { ContextMenu } from "@mos/ui/components/context-menu";
import { IconButton } from "@mos/ui/components/icon-button";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRight, Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { useRef, useState, type ReactElement, cloneElement, type ComponentProps } from "react";

import { useWorld } from "../world";
import type { EditTarget } from "./edit-sheet";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import { itemInScope, useAllItems, useEffectiveScope } from "./live";
import type { DeleteTarget } from "./removal";
import { InlineRename, renameKey, renameShortcut, type RenameTarget } from "./place-rename";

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
  readonly target: RenameTarget;
  readonly actions: ReturnType<typeof useLibraryActions>;
  readonly children: ReactElement<ComponentProps<typeof SidebarRow>>;
};

const Editable = ({ edit, remove, target, actions, children }: EditableProps) => {
  const [renaming, setRenaming] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const start = () => setRenaming(true);
  if (renaming)
    return (
      <div className="flex h-row items-center gap-2.5 px-2">
        {children.props.icon}
        <InlineRename
          compact
          target={target}
          onDone={() => {
            setRenaming(false);
            requestAnimationFrame(() => row.current?.querySelector<HTMLElement>("a, button")?.focus());
          }}
        />
      </div>
    );
  return (
    <div ref={row}>
      <ContextMenu
        actions={[
          { id: "rename", label: "Rename", shortcut: renameShortcut, icon: <Pencil />, onSelect: start },
          {
            id: "edit",
            label: edit.kind === "project" ? "Edit project" : "Edit Space",
            icon: <Settings2 />,
            onSelect: (row) => actions.edit(edit, row, { side: "right", align: "start" }),
          },
          { id: "delete", label: "Delete…", icon: <Trash2 />, tone: "danger", onSelect: () => actions.remove(remove) },
        ]}
      >
        {cloneElement(children, {
          onDoubleClick: start,
          onKeyDown: (event) => renameKey(event, start),
          "aria-keyshortcuts": renameShortcut,
        })}
      </ContextMenu>
    </div>
  );
};

/** Projects with a folder on the selected computer, or every project when no computer is selected. */
export const ProjectsSection = ({ expanded, onToggle }: SectionProps) => {
  const world = useWorld();
  const router = useRouter();
  const scope = useEffectiveScope();
  const items = useAllItems();
  const actions = useLibraryActions();
  const projects =
    scope.kind === "computer"
      ? world.projects.filter((project) => project.locations.some((at) => at.computerId === scope.computerId))
      : world.projects;
  return (
    <>
      <SectionHeader
        label="Projects"
        hint="⌥P"
        count={projects.length}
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
      {expanded && projects.length === 0 ? (
        <SidebarRow icon={<Plus />} label="New project" render={<Link to="/projects/new" />} />
      ) : null}
      {expanded
        ? projects.map((project) => {
            const count = items.filter((item) => item.projectId === project.id).length;
            return (
              <Editable
                key={project.id}
                edit={{ kind: "project", id: project.id }}
                target={{ kind: "project", item: project }}
                remove={{ kind: "project", id: project.id }}
                actions={actions}
              >
                <SidebarRow
                  icon={libraryIcon(project)}
                  label={project.name}
                  selected={scope.kind === "project" && scope.projectId === project.id}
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

/** Spaces that touch the selected computer, or every Space when no computer is selected. */
export const SpacesSection = ({ expanded, onToggle }: SectionProps) => {
  const world = useWorld();
  const scope = useEffectiveScope();
  const items = useAllItems();
  const actions = useLibraryActions();
  const spaces =
    scope.kind === "computer"
      ? world.spaces.filter(
          (space) =>
            space.startIn?.computerId === scope.computerId ||
            items.some(
              (item) =>
                item.computerId === scope.computerId && itemInScope(world, { kind: "space", spaceId: space.id }, item),
            ),
        )
      : world.spaces;
  const createSpace = (anchor: Element) =>
    actions.edit({ kind: "new-space" }, anchor, { side: "right", align: "start" });
  return (
    <>
      <SectionHeader
        label="Spaces"
        hint="⌥S"
        count={spaces.length}
        expanded={expanded}
        onToggle={onToggle}
        actions={<SectionActions noun="Space" all="/spaces" onCreate={createSpace} />}
      />
      {expanded && spaces.length === 0 ? (
        <SidebarRow icon={<Plus />} label="New Space" onClick={(event) => createSpace(event.currentTarget)} />
      ) : null}
      {expanded
        ? spaces.map((space) => {
            const count = items.filter((item) => itemInScope(world, { kind: "space", spaceId: space.id }, item)).length;
            const row = (
              <SidebarRow
                key={space.id}
                icon={libraryIcon(space)}
                label={space.name}
                selected={scope.kind === "space" && scope.spaceId === space.id}
                render={<Link to="/spaces/$spaceId" params={{ spaceId: space.id }} search={{ view: "overview" }} />}
                {...(count > 0 ? { meta: count } : {})}
              />
            );
            if (isLiveSpaceId(space.id)) return row;
            return (
              <Editable
                key={space.id}
                edit={{ kind: "space", id: space.id }}
                target={{ kind: "space", item: space }}
                remove={{ kind: "space", id: space.id }}
                actions={actions}
              >
                {row}
              </Editable>
            );
          })
        : null}
      {actions.ui}
    </>
  );
};
