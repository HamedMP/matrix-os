import type { SpaceStart } from "@mos/contracts";
import { Checkbox } from "@mos/ui/components/checkbox";
import { Select } from "@mos/ui/components/select";

import { computerIcon } from "../labels";
import { useWorld } from "../world";
import { FolderBrowser } from "./folder-browser";
import { useScope } from "./scope";

type Props = {
  readonly startIn: SpaceStart | null;
  readonly saving: boolean;
  readonly compact?: boolean;
  readonly onChange: (next: SpaceStart | null) => void;
};

export const SpaceFolder = ({ startIn, saving, compact = false, onChange }: Props) => {
  const world = useWorld();
  const scope = useScope();
  const home =
    world.computers.find((computer) => scope.kind === "computer" && computer.id === scope.computerId) ??
    world.computers.find((computer) => computer.isThisComputer);
  const computer = world.computers.find((candidate) => candidate.id === startIn?.computerId);
  return (
    <>
      {home ? (
        <Checkbox
          label="Set a start folder"
          checked={startIn !== null}
          onCheckedChange={(checked) => {
            onChange(checked ? { computerId: home.id, path: "~" } : null);
          }}
        />
      ) : null}
      {startIn && computer ? (
        <div className={compact ? "flex flex-col gap-2" : "grid grid-cols-11 items-end gap-2"}>
          <div className="col-span-4">
            <Select
              label="Computer"
              options={world.computers.map((candidate) => ({
                value: candidate.id,
                label: candidate.reachability === "online" ? candidate.name : `${candidate.name} · Offline`,
                icon: computerIcon(candidate),
              }))}
              value={computer.id}
              onValueChange={(computerId) => {
                onChange({ computerId, path: "~" });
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
                onChange({ computerId: computer.id, path });
              }}
            />
          </div>
        </div>
      ) : null}
      {startIn && !computer ? (
        <p role="alert" className="text-small text-destructive">
          This computer is unavailable. Choose another start folder.
        </p>
      ) : null}
    </>
  );
};
