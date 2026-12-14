import { newSpaceId, type ProjectId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { leavePlace } from "../keyboard/navigation";
import { closePlace } from "../keyboard/places";
import { useDispatch, useWorld } from "../world";
import { nameProblem, type Draft } from "./edit-rules";
import { FormPage } from "./form-page";
import { libraryIcon, presetColor } from "./icons";
import { MarkFields } from "./mark-fields";

export const NewSpace = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(() => ({
    name: "",
    icon: "layers",
    color: presetColor(world.spaces.length),
  }));
  const [projectIds, setProjectIds] = useState<readonly ProjectId[]>([]);
  const [failed, setFailed] = useState(false);
  const problem = nameProblem(draft.name, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (problem) return;
    const id = newSpaceId();
    const linked = projectIds.filter((projectId) => world.projects.some((project) => project.id === projectId));
    const result = dispatch({ type: "createSpace", id, ...draft, name: draft.name.trim(), projectIds: linked });
    setFailed(!result.ok);
    if (!result.ok) return;
    closePlace("new-space");
    void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: id } });
  };

  return (
    <FormPage title="New Space" parent="spaces" onSubmit={submit}>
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
          <p className="text-small text-muted-foreground">You can add projects to this Space after you create them.</p>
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
      {failed ? (
        <p role="alert" className="text-small text-destructive">
          Matrix could not create this Space. Check the name, then try again.
        </p>
      ) : null}
      <footer className="flex justify-end gap-2 border-t border-border pt-4">
        <Button variant="ghost" size="md" onClick={() => leavePlace(router, { kind: "new-space" }, { kind: "spaces" })}>
          Cancel
        </Button>
        <Button variant="primary" size="md" type="submit" disabled={problem !== null}>
          Create Space
        </Button>
      </footer>
    </FormPage>
  );
};
