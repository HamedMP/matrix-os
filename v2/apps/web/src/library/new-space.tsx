import { newSpaceId, type ProjectId, type SpaceStart } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { Kbd } from "@mos/ui/components/kbd";
import { Select } from "@mos/ui/components/select";
import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { useFiles } from "../files/use-files";
import { leavePlace } from "../keyboard/navigation";
import { closePlace } from "../keyboard/places";
import { computerIcon } from "../labels";
import { useDispatch, useWorld } from "../world";
import { nameProblem, type Draft } from "./edit-rules";
import { FolderBrowser } from "./folder-browser";
import { FormPage } from "./form-page";
import { libraryIcon, presetColor } from "./icons";
import { MarkFields } from "./mark-fields";
import { prepareLocations, validLocation } from "./new-project-folders";

export const NewSpace = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const files = useFiles();
  const [draft, setDraft] = useState<Draft>(() => ({
    name: "",
    icon: "layers",
    color: presetColor(world.spaces.length),
  }));
  const [projectIds, setProjectIds] = useState<readonly ProjectId[]>([]);
  const [startIn, setStartIn] = useState<SpaceStart | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const problem = nameProblem(draft.name, []);
  const home = world.computers.find((computer) => computer.isThisComputer) ?? world.computers[0];
  const computer = world.computers.find((candidate) => candidate.id === startIn?.computerId);
  const valid = problem === null && (startIn === null || (computer !== undefined && validLocation(startIn.path)));
  const cancel = () => {
    if (!saving) leavePlace(router, { kind: "new-space" }, { kind: "spaces" });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setFailed(null);
    try {
      let start: SpaceStart | null = null;
      if (startIn !== null) {
        const checked = await prepareLocations(
          files,
          world.computers,
          [{ computerId: startIn.computerId, location: startIn.path }],
          "existing",
          "",
          new Map(),
        );
        if (!checked.ok) return setFailed(checked.error);
        start = checked.locations[0] ?? null;
      }
      const id = newSpaceId();
      const linked = projectIds.filter((projectId) => world.projects.some((project) => project.id === projectId));
      const result = dispatch({
        type: "createSpace",
        id,
        ...draft,
        name: draft.name.trim(),
        projectIds: linked,
        startIn: start,
      });
      if (!result.ok) return setFailed("Matrix could not create this Space. Check the name, then try again.");
      closePlace("new-space");
      void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: id } });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      console.error("New Space could not be created", error);
      setFailed("Matrix could not access the start folder. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage title="New Space" parent="spaces" onSubmit={(event) => void submit(event)} onCancel={cancel}>
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
        <MarkFields
          noun="Space"
          draft={draft}
          onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
          problem={problem}
          autoFocus
          creating
        />
        <section className="flex flex-col gap-1">
          <h2 className="text-small font-medium text-muted-foreground">Projects</h2>
          {world.projects.length === 0 ? (
            <p className="text-small text-muted-foreground">
              You can add projects to this Space after you create them.
            </p>
          ) : (
            world.projects.map((project) => (
              <Checkbox
                key={project.id}
                label={project.name}
                icon={libraryIcon(project)}
                checked={projectIds.includes(project.id)}
                onCheckedChange={(checked) =>
                  setProjectIds((current) =>
                    checked ? [...current, project.id] : current.filter((projectId) => projectId !== project.id),
                  )
                }
              />
            ))
          )}
        </section>
        {home ? (
          <Checkbox
            label="Set a start folder"
            checked={startIn !== null}
            onCheckedChange={(checked) => {
              setFailed(null);
              setStartIn(checked ? { computerId: home.id, path: "~" } : null);
            }}
          />
        ) : null}
        {startIn && computer ? (
          <div className="grid grid-cols-11 items-end gap-2">
            <div className="col-span-4">
              <Select
                label="Computer"
                options={world.computers.map((candidate) => ({
                  value: candidate.id,
                  label: candidate.name,
                  icon: computerIcon(candidate),
                }))}
                value={computer.id}
                onValueChange={(computerId) => {
                  setFailed(null);
                  setStartIn({ computerId, path: "~" });
                }}
              />
            </div>
            <div className="col-span-7">
              <FolderBrowser
                key={computer.id}
                label="Start folder"
                computer={computer}
                value={startIn.path}
                disabled={saving}
                onValueChange={(path) => {
                  setFailed(null);
                  setStartIn({ computerId: computer.id, path });
                }}
              />
            </div>
          </div>
        ) : null}
      </fieldset>
      {failed ? (
        <p role="alert" className="text-small text-destructive">
          {failed}
        </p>
      ) : null}
      <footer className="flex justify-end gap-2 border-t border-border pt-4">
        <Button variant="ghost" size="md" disabled={saving} onClick={cancel}>
          Cancel<Kbd>Esc</Kbd>
        </Button>
        <Button variant="primary" size="md" type="submit" disabled={!valid || saving}>
          {saving ? "Creating…" : "Create Space"}
          <Kbd>⌘↵</Kbd>
        </Button>
      </footer>
    </FormPage>
  );
};
