import { ComputerTab, computersToTree, useStudioComputers, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { studioRefComputerId } from "@matrix-os/contracts/studio";
import { desktopComputersStore } from "../../stores/studio/computers";

/** The registered `computer` tab surface on Electron (R21, 3b.17). */
export function DesktopComputerTab({ tabRef }: TabSurfaceProps) {
  const fleet = useStudioComputers(desktopComputersStore);
  const tree = computersToTree(fleet, Date.now());
  // The `computer` surface only gets computer refs; a shared ref names no computer, so it would show none.
  const computerId = studioRefComputerId(tabRef);
  const computer = computerId ? tree.find((c) => c.id === computerId) ?? null : null;
  const entry = computerId ? fleet.computers[computerId] : undefined;
  return (
    <ComputerTab
      computer={computer}
      version={entry?.version}
      ports={entry?.summary?.ports}
      onReconnect={() => { if (computerId) desktopComputersStore.reconnect(computerId); }}
    />
  );
}
