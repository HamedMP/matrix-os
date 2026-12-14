import { newSpaceId, type ProjectId, type SpaceId, type SpaceStart } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { SheetFooter, SheetPopover, type Anchor } from "@mos/ui/components/sheet-popover";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState, type FormEvent, type RefObject } from "react";

import { useFiles } from "../files/use-files";
import { useDispatch, useWorld } from "../world";
import { nameProblem, type Draft } from "./edit-rules";
import { presetColor } from "./icons";
import { prepareLocations, validLocation } from "./new-project-folders";
import { SpaceFolder } from "./space-folder";
import { MarkFields } from "./mark-fields";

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
        ? world.spaces.find((space) => space.id === target.id)
        : undefined;
  const [draft, setDraft] = useState<Draft>(() =>
    item
      ? { name: item.name, icon: item.icon, color: item.color }
      : { name: "", icon: "layers", color: presetColor(world.spaces.length) },
  );
  const files = useFiles();
  const initial = item && "startIn" in item ? item.startIn : null;
  const [startIn, setStartIn] = useState<SpaceStart | null>(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const invalid = startIn !== null && !validLocation(startIn.path);
  const problem = nameProblem(draft.name, target.kind === "project" ? world.projects : [], item?.id);

  if (target.kind !== "new-space" && !item) {
    return <p className="text-body text-muted-foreground">It was deleted, so there is nothing to edit.</p>;
  }

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || invalid || saving) return;
    const fields = { name: draft.name.trim(), icon: draft.icon, color: draft.color };
    setSaving(true);
    setFailed(null);
    const form = event.currentTarget;
    try {
      let start = startIn;
      if (startIn && startIn !== initial) {
        const checked = await prepareLocations(
          files,
          world.computers,
          [{ computerId: startIn.computerId, location: startIn.path }],
          "existing",
          "",
          new Map(),
        );
        if (!form.isConnected) return;
        if (!checked.ok) return setFailed(checked.error);
        start = checked.locations[0] ?? null;
      }
      const created = newSpaceId();
      const result =
        target.kind === "project"
          ? dispatch({ type: "updateProject", id: target.id, ...fields })
          : target.kind === "space"
            ? dispatch({
                type: "updateSpace",
                id: target.id,
                ...fields,
                ...(start === initial ? {} : { startIn: start }),
              })
            : dispatch({ type: "createSpace", id: created, ...fields, startIn: start });
      if (!result.ok) return setFailed("Matrix could not save these changes. Try again.");
      onDone();
      if (target.kind === "new-space") void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: created } });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setFailed("Matrix could not access the start folder. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void save(event)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || event.defaultPrevented) return;
        if (
          !event.metaKey &&
          !event.ctrlKey &&
          (!(event.target instanceof HTMLElement) || !event.target.closest("[role=radio]"))
        )
          return;
        event.preventDefault();
        event.currentTarget.requestSubmit();
      }}
      className="flex flex-col gap-3.5"
    >
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3.5">
        <MarkFields
          noun={target.kind === "project" ? "project" : "Space"}
          draft={draft}
          onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
          problem={problem}
          inputRef={inputRef}
        />
        {target.kind !== "project" ? (
          <SpaceFolder
            compact
            startIn={startIn}
            saving={saving}
            onChange={(next) => {
              setFailed(null);
              setStartIn(next);
            }}
          />
        ) : null}
      </fieldset>
      {failed ? (
        <p role="alert" className="text-small text-destructive">
          {failed}
        </p>
      ) : null}
      <SheetFooter>
        <Button variant="ghost" size="md" onClick={onDone}>
          Cancel<Kbd>Esc</Kbd>
        </Button>
        <Button variant="primary" size="md" type="submit" disabled={problem !== null || saving || invalid}>
          {saving ? "Saving…" : target.kind === "new-space" ? "Create Space" : "Save changes"}
          <Kbd>⌘↵</Kbd>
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
