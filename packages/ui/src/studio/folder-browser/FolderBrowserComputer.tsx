import { Cloud, Laptop, Server } from "lucide-react";
import type { StudioComputerId } from "@matrix-os/contracts/studio";
import { ComputerMark } from "../primitives/ComputerMark.js";
import type { StudioFolderBrowserComputer } from "./folder-browser-host.js";

export function computerKind(id: StudioComputerId) {
  return id === "local" ? { title: "Local", Icon: Laptop } : id.startsWith("ssh:")
    ? { title: "SSH", Icon: Server } : { title: "Matrix VPS", Icon: Cloud };
}

export function FolderBrowserComputerMark({ computer }: { computer: StudioFolderBrowserComputer }) {
  const { Icon } = computerKind(computer.computerId);
  return computer.identity ? <ComputerMark identity={computer.identity} size="lg" /> :
    <Icon aria-hidden size={16} className={computer.computerId === "local" ? "st-folder-browser-local" :
      computer.computerId.startsWith("ssh:") ? "st-folder-browser-ssh" : "st-folder-browser-hosted"} />;
}
