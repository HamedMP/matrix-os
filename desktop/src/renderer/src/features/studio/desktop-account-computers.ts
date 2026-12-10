import { StudioComputerIdSchema, displayComputerName } from "@matrix-os/contracts/studio";

/**
 * Every computer on the account for the Inbox's computer filter (lead: QA has Main + QA Laptop): the runtime computers
 * (`useRuntimeComputers`) by their Studio id `computer:<slot>`, then This computer and SSH machines. A slot the Studio
 * id rule refuses is left out rather than crashing the Inbox.
 */
export function desktopAccountComputers(
  runtime: readonly { runtimeSlot: string; label: string }[],
  local: readonly { id: string; label: string }[],
): { id: string; label: string }[] {
  const matrix = runtime.flatMap((computer) => {
    const id = StudioComputerIdSchema.safeParse(`computer:${computer.runtimeSlot}`);
    return id.success ? [{ id: id.data, label: displayComputerName(computer.label) }] : [];
  });
  return [...matrix, ...local.map((computer) => ({ id: computer.id, label: computer.label }))];
}
