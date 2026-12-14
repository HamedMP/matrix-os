import { newSpaceId, type ProjectId, type SpaceId, type SpaceStart } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { SheetFooter, SheetPopover, type Anchor } from "@mos/ui/components/sheet-popover";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState, type FormEvent, type RefObject } from "react";

import { useDispatch, useWorld } from "../world";
import { nameProblem, type Draft } from "./edit-rules";
import { presetColor } from "./icons";
import { MarkFields } from "./mark-fields";
import { SpaceStartFields } from "./space-start";

export type EditTarget =
  | { readonly kind: "project"; readonly id: ProjectId }
  | { readonly kind: "space"; readonly id: SpaceId }
  | { readonly kind: "new-space" };

export type Placement = { readonly side?: "bottom" | "right"; readonly align?: "start" | "center" | "end" };

export type Editing = {
  readonly target: EditTarget;
  readonly anchor: Anchor;
  readonly placement: Placement;
  readonly nonce: number;
};

const titles: Record<EditTarget["kind"], string> = {
  project: "Edit project",
  space: "Edit Space",
  "new-space": "New Space",
};

type EditFormProps = {
  readonly target: EditTarget;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onDone: () => void;
};

const EditForm = ({ target, inputRef, onDone }: EditFormProps) => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const item =
    target.kind === "project"
      ? world.projects.find((project) => project.id === target.id)
      : target.kind === "space"
        ? world.spaces.find((candidate) => candidate.id === target.id)
        : undefined;
  const [draft, setDraft] = useState<Draft>(() =>
    item
      ? { name: item.name, icon: item.icon, color: item.color }
      : { name: "", icon: "layers", color: presetColor(world.spaces.length) },
  );
  const space = target.kind === "space" ? world.spaces.find((candidate) => candidate.id === target.id) : undefined;
  const [start, setStart] = useState<SpaceStart | null>(() => space?.startIn ?? null);
  const [failed, setFailed] = useState(false);
  const problem = nameProblem(draft.name, target.kind === "project" ? world.projects : [], item?.id);

  if (target.kind !== "new-space" && !item) {
    return <p className="text-body text-muted-foreground">It was deleted, so there is nothing to edit.</p>;
  }

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (problem) return;
    const fields = { name: draft.name.trim(), icon: draft.icon, color: draft.color };
    if (target.kind === "new-space") {
      const id = newSpaceId();
      const result = dispatch({ type: "createSpace", id, ...fields });
      setFailed(!result.ok);
      if (!result.ok) return;
      onDone();
      void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: id } });
      return;
    }
    const result =
      target.kind === "project"
        ? dispatch({ type: "updateProject", id: target.id, ...fields })
        : dispatch({ type: "updateSpace", id: target.id, ...fields, startIn: start });
    setFailed(!result.ok);
    if (result.ok) onDone();
  };

  return (
    <form
      onSubmit={save}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        if (!(event.target instanceof HTMLElement) || !event.target.closest("[role=radio]")) return;
        event.preventDefault();
        event.currentTarget.requestSubmit();
      }}
      className="flex flex-col gap-3.5"
    >
      <MarkFields
        noun={target.kind === "project" ? "project" : "Space"}
        draft={draft}
        onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        problem={problem}
        inputRef={inputRef}
      />
      {space ? <SpaceStartFields world={world} space={space} start={start} onChange={setStart} stacked /> : null}
      {failed ? (
        <p role="alert" className="text-small text-destructive">
          Matrix could not save these changes. Try again.
        </p>
      ) : null}
      <SheetFooter>
        <Button variant="ghost" size="md" onClick={onDone} title="Cancel · Esc">
          Cancel
        </Button>
        <Button variant="primary" size="md" type="submit" title="Save · Enter" disabled={problem !== null}>
          {target.kind === "new-space" ? "Create Space" : "Save changes"}
        </Button>
      </SheetFooter>
    </form>
  );
};

type EditSheetProps = {
  readonly editing: Editing | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
};

export const EditSheet = ({ editing, open, onOpenChange }: EditSheetProps) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <SheetPopover
      open={open && editing !== null}
      onOpenChange={onOpenChange}
      anchor={editing?.anchor ?? null}
      title={editing ? titles[editing.target.kind] : ""}
      initialFocus={input}
      {...(editing?.placement.side ? { side: editing.placement.side } : {})}
      {...(editing?.placement.align ? { align: editing.placement.align } : {})}
    >
      {editing ? (
        <EditForm key={editing.nonce} target={editing.target} inputRef={input} onDone={() => onOpenChange(false)} />
      ) : null}
    </SheetPopover>
  );
};
