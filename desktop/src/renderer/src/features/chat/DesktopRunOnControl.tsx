import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { matrixComputerAvailabilityLabel } from "@matrix-os/contracts";
import { ChatRunOnControl, chatRunOnHarnessLabels } from "@matrix-os/ui";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";

/**
 * Electron Studio's Run on (Figma 93.5) in the composer context row: the owner's Matrix computers from the runtime
 * inventory. Chat still runs on this window's connected computer, so choosing another one (new or empty chat only)
 * switches the window's computer through the runtime switcher; the chat composer then talks to that computer.
 */
export function DesktopRunOnControl({ chatStarted, catalog, currentLabel, menuSide }: {
  chatStarted: boolean;
  catalog: CanonicalProviderCatalog | null | undefined;
  currentLabel?: string;
  menuSide?: "top" | "bottom";
}) {
  // Studio's computers store loads this inventory when Studio starts; Run on only reads it.
  const computers = useRuntimeComputers((state) => state.computers);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const harnesses = chatRunOnHarnessLabels(catalog);
  const choices = computers.map((computer) => ({
    id: `computer:${computer.runtimeSlot}`,
    name: computer.label,
    harnesses: computer.runtimeSlot === runtimeSlot ? harnesses : [],
    ...(computer.availability === "available" ? {} : { unavailableReason: matrixComputerAvailabilityLabel(computer) }),
  }));
  return (
    <ChatRunOnControl computers={choices} currentId={`computer:${runtimeSlot}`} chatStarted={chatStarted}
      menuZIndex={DESKTOP_Z_INDEX.popover} {...(menuSide ? { menuSide } : {})} {...(currentLabel ? { currentLabel } : {})}
      onSelect={(id) => { void useRuntimeComputers.getState().select(id.slice("computer:".length)); }} />
  );
}
