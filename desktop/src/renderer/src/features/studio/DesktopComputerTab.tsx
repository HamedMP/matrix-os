import { ComputerTab, computersToTree, useStudioComputers, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { desktopComputersStore } from "../../stores/studio/computers";

/** The registered `computer` tab surface on Electron (R21, 3b.17). */
export function DesktopComputerTab({ tabRef }: TabSurfaceProps) {
  const fleet = useStudioComputers(desktopComputersStore);
  const tree = computersToTree(fleet, Date.now());
  const computer = tree.find((c) => c.id === tabRef.computerId) ?? null;
  const entry = fleet.computers[tabRef.computerId];
  return (
    <ComputerTab
      computer={computer}
      version={entry?.version}
      ports={entry?.summary?.ports}
      onReconnect={() => desktopComputersStore.reconnect(tabRef.computerId)}
    />
  );
}
