import { FileName, newProjectId, newSpaceId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { folderBasename } from "@mos/ui/components/column-browser";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { Select } from "@mos/ui/components/select";
import { TextField } from "@mos/ui/components/text-field";
import { toast } from "@mos/ui/lib/toast";
import { useRouter } from "@tanstack/react-router";
import { FolderOpen, Plus, X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { useFiles } from "../files/use-files";
import { leavePlace } from "../keyboard/navigation";
import { closePlace } from "../keyboard/places";
import { computerIcon } from "../labels";
import { useDispatch, useWorld } from "../world";
import { useScope } from "./scope";
import { nameProblem, takenMessage } from "./edit-rules";
import { FolderBrowser } from "./folder-browser";
import { FormPage } from "./form-page";
import { presetColor } from "./icons";
import { folderPath, prepareLocations, validLocation, type Mode, type Row } from "./new-project-folders";

const modes = [
  { value: "new", label: "New folder" },
  { value: "existing", label: "Existing folder" },
] as const;

export const NewProject = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const files = useFiles();
  const scope = useScope();
  const home =
    world.computers.find((computer) => scope.kind === "computer" && computer.id === scope.computerId) ??
    world.computers.find((computer) => computer.isThisComputer) ??
    world.computers[0];
  const [mode, setMode] = useState<Mode>("new");
  const [enteredName, setEnteredName] = useState<string | null>(null);
  const [rows, setRows] = useState<readonly Row[]>(home ? [{ computerId: home.id, location: "~" }] : []);
  const [withSpace, setWithSpace] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const made = useRef(new Map<string, string>());
  const primaryLocation = rows[0]?.location ?? "";
  const name =
    enteredName ??
    (mode === "existing" && validLocation(primaryLocation) ? folderBasename(primaryLocation).slice(0, 80) : "");
  const naming = nameProblem(name, world.projects);
  const pathProblem = rows.some((row) => row.location.trim() && !validLocation(row.location));
  const folderNameProblem = mode === "new" && name.trim() !== "" && !FileName.safeParse(name.trim()).success;
  const validation =
    naming === "taken"
      ? takenMessage
      : folderNameProblem
        ? "Use a folder name without slashes."
        : pathProblem
          ? "Use a location that starts with ~ or an absolute path."
          : null;
  const valid = naming === null && !validation && rows.length > 0 && rows.every((row) => validLocation(row.location));

  const unused = world.computers.filter((computer) => !rows.some((row) => row.computerId === computer.id));
  const update = (index: number, patch: Partial<Row>) => {
    setProblem(null);
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...patch } : row)));
  };
  const cancel = () => {
    if (!saving) leavePlace(router, { kind: "new-project" }, { kind: "projects" });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      const result = await prepareLocations(files, world.computers, rows, mode, name.trim(), made.current);
      if (!result.ok) return setProblem(result.error);
      const id = newProjectId();
      const mark = { icon: "code", color: presetColor(world.projects.length) } as const;
      const fields = { name: name.trim(), ...mark };
      const created = dispatch({ type: "createProject", id, ...fields, locations: [...result.locations] });
      if (!created.ok)
        return setProblem("Matrix could not save this project. Check the name and folders, then try again.");
      const startIn = result.locations[0];
      if (withSpace && startIn) {
        const space = dispatch({ type: "createSpace", id: newSpaceId(), ...fields, projectIds: [id], startIn });
        if (!space.ok) {
          toast({ title: "Space could not be created", body: "Your project is ready.", tone: "failed" });
        }
      }
      closePlace("new-project");
      void router.navigate({ to: "/projects/$projectId", params: { projectId: id } });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      console.error("New project could not be created", error);
      setProblem("Matrix could not access the project folders. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage title="New project" parent="projects" onCancel={cancel} onSubmit={(event) => void submit(event)}>
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
        <SegmentedControl
          label="Folder"
          segments={modes}
          value={mode}
          onValueChange={(next) => {
            setMode(next);
            setProblem(null);
          }}
        />
        <TextField
          label="Project name"
          value={name}
          onValueChange={(next) => {
            setEnteredName(next);
            setProblem(null);
          }}
          placeholder="e.g. matrix-studio"
          maxLength={80}
          autoFocus
        />
        <div className="flex flex-col gap-3">
          {rows.map((row, index) => {
            const computer = world.computers.find((candidate) => candidate.id === row.computerId);
            if (!computer)
              return (
                <div
                  key={row.computerId}
                  className="flex items-center justify-between text-small text-muted-foreground"
                >
                  Computer removed
                  <Button
                    variant="ghost"
                    onClick={() => setRows((current) => current.filter((_, position) => position !== index))}
                  >
                    Remove location
                  </Button>
                </div>
              );
            const options = [computer, ...unused].map((candidate) => ({
              value: candidate.id,
              label: candidate.reachability === "online" ? candidate.name : `${candidate.name} · Offline`,
              icon: computerIcon(candidate),
            }));
            const location = folderPath(mode, row.location, name);
            return (
              <div key={row.computerId} className="flex flex-col gap-1.5">
                <div className="grid grid-cols-11 items-end gap-2">
                  <div className="col-span-4">
                    <Select
                      label="Computer"
                      hideLabel={index > 0}
                      options={options}
                      value={row.computerId}
                      onValueChange={(computerId) => update(index, { computerId, location: "~" })}
                    />
                  </div>
                  <div className="col-span-7 flex items-end gap-1.5">
                    <div className="min-w-0 flex-1">
                      <FolderBrowser
                        label="Location"
                        hideLabel={index > 0}
                        computer={computer}
                        value={row.location}
                        disabled={saving}
                        onValueChange={(value) => update(index, { location: value })}
                      />
                    </div>
                    {index > 0 ? (
                      <IconButton
                        label="Remove computer"
                        icon={<X />}
                        onClick={() => {
                          setRows((current) => current.filter((_, position) => position !== index));
                          setProblem(null);
                        }}
                      />
                    ) : null}
                  </div>
                </div>
                <p className="flex items-center gap-1.5 text-small text-muted-foreground">
                  <FolderOpen className="size-4" aria-hidden="true" />
                  <span className="truncate" title={location}>
                    {mode === "new" && !name.trim() ? `${row.location || "~"} / project-name` : location}
                  </span>
                </p>
              </div>
            );
          })}
          {unused[0] && rows.length < 16 ? (
            <span className="-ml-2 flex">
              <Button
                variant="ghost"
                onClick={() => {
                  const next = unused[0];
                  if (next) setRows((current) => [...current, { computerId: next.id, location: "~" }]);
                }}
              >
                <Plus />
                Add another computer
              </Button>
            </span>
          ) : null}
        </div>
        <Checkbox label="Create a Space for this project" checked={withSpace} onCheckedChange={setWithSpace} />
      </fieldset>
      {problem || validation ? (
        <p role="alert" className="text-small text-destructive">
          {problem ?? validation}
        </p>
      ) : null}
      <footer className="flex justify-end gap-2 border-t border-border pt-4">
        <Button variant="ghost" size="md" disabled={saving} onClick={cancel}>
          Cancel<Kbd>Esc</Kbd>
        </Button>
        <Button variant="primary" size="md" type="submit" disabled={!valid || saving}>
          {saving ? "Creating…" : mode === "existing" ? "Open project" : "Create project"}
          <Kbd>⌘↵</Kbd>
        </Button>
      </footer>
    </FormPage>
  );
};
