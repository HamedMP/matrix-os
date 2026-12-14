import { newProjectId, newSpaceId, type Computer, type ComputerId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { IconButton } from "@mos/ui/components/icon-button";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { Select } from "@mos/ui/components/select";
import { TextField } from "@mos/ui/components/text-field";
import { useRouter } from "@tanstack/react-router";
import { FolderOpen, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";

import { useFiles } from "../files/use-files";
import { closePlace } from "../keyboard/places";
import { leavePlace } from "../keyboard/navigation";
import { computerIcon } from "../labels";
import { useDispatch, useWorld } from "../world";
import { nameProblem, type Draft } from "./edit-rules";
import { FolderBrowser } from "./folder-browser";
import { FormPage } from "./form-page";
import { presetColor } from "./icons";
import { MarkFields } from "./mark-fields";
import { createFolders, folderPath, saveNote, type Mode, type Row } from "./new-project-folders";

const modes = [
  { value: "new", label: "New folder" },
  { value: "existing", label: "Existing folder" },
] as const;

const basename = (path: string) => path.replace(/\/+$/, "").split("/").findLast(Boolean) ?? "";

export const NewProject = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const files = useFiles();
  const home = world.computers.find((computer) => computer.isThisComputer) ?? world.computers[0];
  const [mode, setMode] = useState<Mode>("new");
  const [draft, setDraft] = useState<Draft>(() => ({
    name: "",
    icon: "code",
    color: presetColor(world.projects.length),
  }));
  const name = draft.name;
  const [rows, setRows] = useState<readonly Row[]>(home ? [{ computerId: home.id, location: "~" }] : []);
  const [withSpace, setWithSpace] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const computerOf = (id: ComputerId): Computer | undefined => world.computers.find((computer) => computer.id === id);
  const browsable = (row: Row) =>
    files.availability === "available" && computerOf(row.computerId)?.isThisComputer === true;
  const real = rows.length > 0 && rows.every(browsable);
  const computerOptions = world.computers.map((computer) => ({
    value: computer.id,
    label: computer.name,
    icon: computerIcon(computer),
  }));
  const unused = world.computers.filter((computer) => !rows.some((row) => row.computerId === computer.id));
  const naming = nameProblem(name, world.projects);
  const valid = naming === null && rows.length > 0 && rows.every((row) => row.location.trim().length > 0) && !saving;
  const update = (index: number, patch: Partial<Row>) => {
    setProblem(null);
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...patch } : row)));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    setSaving(true);
    const made = mode === "new" ? await createFolders(files, rows.filter(browsable), name) : null;
    setSaving(false);
    if (made) return setProblem(made);
    const id = newProjectId();
    const locations = rows.map((row) => ({ computerId: row.computerId, path: folderPath(mode, row.location, name) }));
    const created = dispatch({
      type: "createProject",
      id,
      name: name.trim(),
      icon: draft.icon,
      color: draft.color,
      locations,
    });
    const first = locations[0];
    const space =
      created.ok && withSpace && first
        ? dispatch({
            type: "createSpace",
            id: newSpaceId(),
            name: name.trim(),
            icon: draft.icon,
            color: draft.color,
            projectIds: [id],
            startIn: first,
          })
        : created;
    if (!created.ok || !space.ok)
      setProblem("Matrix could not save this project. Check the name and folders, then try again.");
    if (!created.ok) return;
    closePlace("new-project");
    void router.navigate({ to: "/projects/$projectId", params: { projectId: id } });
  };

  return (
    <FormPage title="New project" parent="projects" onSubmit={(event) => void submit(event)}>
      <SegmentedControl label="Folder" segments={modes} value={mode} onValueChange={setMode} />
      <MarkFields
        noun="project"
        draft={draft}
        onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        problem={naming}
        autoFocus
        creating
      />
      <div className="flex flex-col gap-3">
        {rows.map((row, index) => (
          <div key={row.computerId} className="flex flex-col gap-2">
            <div className="grid grid-cols-5 items-end gap-2.5">
              <div className="col-span-2">
                <Select
                  label="Computer"
                  hideLabel={index > 0}
                  options={computerOptions.filter(
                    (option) =>
                      option.value === row.computerId || unused.some((computer) => computer.id === option.value),
                  )}
                  value={row.computerId}
                  onValueChange={(computerId) => update(index, { computerId, location: "~" })}
                />
              </div>
              <div className="col-span-3 flex items-end gap-1.5">
                <div className="min-w-0 flex-1">
                  <TextField
                    label={mode === "new" ? "Location" : "Project folder"}
                    hideLabel={index > 0}
                    value={row.location}
                    onValueChange={(location) => update(index, { location })}
                    placeholder={mode === "new" ? "~" : "~/code/site"}
                    maxLength={4096}
                  />
                </div>
                {index > 0 ? (
                  <IconButton
                    label="Remove computer"
                    icon={<X />}
                    onClick={() => setRows((current) => current.filter((_, position) => position !== index))}
                  />
                ) : null}
              </div>
            </div>
            {browsable(row) ? (
              <FolderBrowser
                files={files}
                start={row.location}
                selected={row.location}
                onPick={(location) => {
                  update(index, { location });
                  if (mode === "existing" && !name.trim())
                    setDraft((current) => ({ ...current, name: basename(location) }));
                }}
              />
            ) : null}
            <p className="flex items-center gap-1.5 text-small text-muted-foreground">
              <FolderOpen className="size-4" aria-hidden="true" />
              <span className="truncate">{folderPath(mode, row.location, name)}</span>
            </p>
          </div>
        ))}
        {unused[0] ? (
          <span className="flex">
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
      {real ? null : <p className="text-small text-muted-foreground">{saveNote(files.availability === "available")}</p>}
      {problem ? (
        <p role="alert" className="text-small text-destructive">
          {problem}
        </p>
      ) : null}
      <footer className="flex justify-end gap-2 border-t border-border pt-4">
        <Button
          variant="ghost"
          size="md"
          onClick={() => leavePlace(router, { kind: "new-project" }, { kind: "projects" })}
        >
          Cancel
        </Button>
        <Button variant="primary" size="md" type="submit" disabled={!valid}>
          {saving ? "Creating…" : mode === "existing" ? "Open project" : "Create project"}
        </Button>
      </footer>
    </FormPage>
  );
};
