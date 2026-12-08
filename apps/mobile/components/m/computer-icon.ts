import {
  AllComputersIcon,
  CloudComputerIcon,
  LaptopComputerIcon,
  ServerComputerIcon,
} from "@/components/m/icons";
import type { IconData } from "@/components/ui";
import type { StudioComputer } from "@/lib/studio/model";

export function computerIcon(kind: StudioComputer["kind"] | "all"): IconData {
  if (kind === "all") return AllComputersIcon;
  if (kind === "owned") return LaptopComputerIcon;
  if (kind === "self_hosted") return ServerComputerIcon;
  return CloudComputerIcon;
}

