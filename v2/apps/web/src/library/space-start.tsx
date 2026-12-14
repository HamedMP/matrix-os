import { projectsIn, type WorldSnapshot } from "@mos/client";
import type { ComputerId, Space, SpaceStart } from "@mos/contracts";
import { Select } from "@mos/ui/components/select";
import { Folder } from "lucide-react";

import { computerIcon } from "../labels";

const home = "~";

export const SpaceStartFields = ({
  world,
  space,
  start,
  stacked = false,
  onChange,
}: {
  readonly world: WorldSnapshot;
  readonly space: Space;
  readonly start: SpaceStart | null;
  readonly stacked?: boolean;
  readonly onChange: (start: SpaceStart) => void;
}) => {
  const computerId =
    start?.computerId ?? world.computers.find((entry) => entry.isThisComputer)?.id ?? world.computers[0]?.id;
  if (!computerId)
    return <p className="text-small text-muted-foreground">Add a computer to choose a starting folder.</p>;
  const projects = projectsIn(world, space);
  const folderOptions = (id: ComputerId) =>
    [
      { value: home, label: "Home (~)", icon: <Folder /> },
      ...projects.flatMap((project) =>
        project.locations
          .filter((location) => location.computerId === id)
          .map((location) => ({ value: location.path, label: project.name, icon: <Folder /> })),
      ),
    ].filter((folder, index, entries) => entries.findIndex((entry) => entry.value === folder.value) === index);

  const options = folderOptions(computerId);
  const path = start?.path ?? home;
  const folders = options.some((folder) => folder.value === path)
    ? options
    : [...options, { value: path, label: path, icon: <Folder /> }];

  return (
    <div
      className={stacked ? "flex flex-col gap-3" : "flex min-h-8 flex-wrap items-center gap-2 text-muted-foreground"}
    >
      {stacked ? null : <span>Start new sessions in</span>}
      <Select
        label={stacked ? "Start new sessions in" : "Folder"}
        hideLabel={!stacked}
        variant={stacked ? "field" : "chip"}
        options={folders}
        value={path}
        onValueChange={(next) => onChange({ computerId, path: next })}
      />
      {stacked ? null : <span>on</span>}
      <Select
        label="Computer"
        hideLabel={!stacked}
        variant={stacked ? "field" : "chip"}
        options={world.computers.map((computer) => ({
          value: computer.id,
          label: computer.name,
          icon: computerIcon(computer),
        }))}
        value={computerId}
        onValueChange={(next) =>
          onChange({
            computerId: next,
            path: folderOptions(next).some((folder) => folder.value === path) ? path : home,
          })
        }
      />
    </div>
  );
};
