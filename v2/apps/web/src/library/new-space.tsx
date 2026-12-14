import { newSpaceId, type LibraryColor, type LibraryIcon, type ProjectId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { TextField } from "@mos/ui/components/text-field";
import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { leavePlace } from "../keyboard/navigation";
import { closePlace } from "../keyboard/places";
import { useDispatch, useWorld } from "../world";
import { FormPage } from "./form-page";
import { libraryIcon } from "./icons";
import { IconAndColour } from "./library-header";

export const NewSpace = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<LibraryIcon>("layers");
  const [color, setColor] = useState<LibraryColor>("blue");
  const [projectIds, setProjectIds] = useState<readonly ProjectId[]>([]);
  const [failed, setFailed] = useState(false);
  const valid = name.trim().length > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const id = newSpaceId();
    const linked = projectIds.filter((projectId) => world.projects.some((project) => project.id === projectId));
    const result = dispatch({ type: "createSpace", id, name, icon, color, projectIds: linked });
    setFailed(!result.ok);
    if (!result.ok) return;
    closePlace("new-space");
    void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: id } });
  };

  return (
    <FormPage title="New Space" parent="spaces" onSubmit={submit}>
      <TextField
        label="Space name"
        value={name}
        onValueChange={setName}
        placeholder="e.g. Release day"
        autoFocus
        maxLength={80}
      />
      <section className="flex flex-col gap-2">
        <h2 className="text-small font-medium">Icon and colour</h2>
        <div className="flex w-fit flex-col gap-2 rounded-md border border-border p-2">
          <IconAndColour
            item={{ name: name || "Space", icon, color }}
            onChange={(patch) => {
              if (patch.icon) setIcon(patch.icon);
              if (patch.color) setColor(patch.color);
            }}
          />
        </div>
      </section>
      <section className="flex flex-col gap-1">
        <h2 className="text-small font-medium">Projects</h2>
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
        <Button variant="primary" size="md" type="submit" disabled={!valid}>
          Create Space
        </Button>
      </footer>
    </FormPage>
  );
};
