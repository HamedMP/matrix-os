import type { HarnessKind, HarnessStatus, Selection } from "@mos/contracts";
import { HarnessIcon as Mark, harnessNames as names, isHarness } from "@mos/ui/components/harness-icon";
import { ChipSelect } from "@mos/ui/components/chip-select";
import { choose, ready } from "./selection";

export const harnessNames = {
  ...names,
  cursor: "Cursor",
  kiro: "Kiro",
  muse: "Muse Code",
  fx: "Fx",
  acp: "ACP registry",
};
export const HarnessIcon = ({ harness }: { harness: HarnessKind | null }) =>
  !harness ? null : isHarness(harness) ? (
    <Mark harness={harness} />
  ) : (
    <span
      aria-hidden="true"
      className="grid size-4 shrink-0 place-items-center rounded-sm bg-muted text-caption font-semibold text-muted-foreground"
    >
      {harnessNames[harness][0]}
    </span>
  );

export function DriverPicker({
  list,
  selection,
  pick,
  locked,
}: {
  list: readonly HarnessStatus[];
  selection: Selection;
  pick: (value: Selection) => void;
  locked: boolean;
}) {
  const options = ready(list)
    .filter((h) => !locked || h.harness === selection.harness)
    .flatMap((h) =>
      h.models.map((model) => ({
        label: harnessNames[h.harness] + " · " + model.name,
        icon: <HarnessIcon harness={h.harness} />,
        value: h.harness + " " + model.id,
        harness: h.harness,
        model: model.id,
      })),
    );
  return (
    <ChipSelect
      label="Agent and model"
      options={options}
      value={selection.harness + " " + selection.model}
      onValueChange={(value) => {
        const option = options.find((o) => o.value === value);
        if (option) pick(choose(list, selection, option.harness, option.model));
      }}
    />
  );
}
