import { currentHost } from "@mos/client/host";
import { MachineChip } from "@mos/ui/components/machine-chip";
import { MatrixMark } from "@mos/ui/components/matrix-mark";
import { cn } from "@mos/ui/lib/utils";
import { Monitor } from "lucide-react";

import { computerStatus } from "../labels";
import { useWorld } from "../world";
import { ModeSwitcher } from "./mode-switcher";

const host = currentHost();
const nativeMacFrame = host.kind === "desktop" && host.platform === "darwin";

export const TopBar = () => {
  const world = useWorld();
  const here = world.computers.find((computer) => computer.isThisComputer);
  return (
    <header
      className={cn(
        "flex h-titlebar shrink-0 items-center gap-2.5 border-b border-border bg-chrome pr-2.5 app-drag",
        nativeMacFrame ? "pl-23" : "pl-3.5",
      )}
    >
      <MatrixMark />
      <span className="font-semibold">Matrix</span>
      <ModeSwitcher trigger="chip" />
      <span className="flex-1" />
      {here ? <MachineChip name={here.name} icon={<Monitor />} status={computerStatus(here)} /> : null}
    </header>
  );
};
