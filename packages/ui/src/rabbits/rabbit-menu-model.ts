import type { RabbitSummary } from "@matrix-os/contracts/rabbits";

export interface RabbitMenuActions {
  onOpen?: (rabbit: RabbitSummary) => void;
  onPauseToggle?: (rabbit: RabbitSummary) => void;
  onRetire?: (rabbit: RabbitSummary) => void;
}

/**
 * L10.5 rabbit menu, in the frame's order. Verbs that are not built yet are
 * hidden, never disabled; "The rabbit" never shows Retire (FR-40).
 */
export function rabbitMenuItems(rabbit: RabbitSummary, actions: RabbitMenuActions): Array<{ id: string; label: string; run: () => void; separatorBefore?: boolean }> {
  const items: Array<{ id: string; label: string; run: () => void; separatorBefore?: boolean }> = [];
  if (actions.onOpen) items.push({ id: "open", label: "Open", run: () => actions.onOpen!(rabbit) });
  if (actions.onPauseToggle) items.push({ id: "pause", label: rabbit.status.state === "paused" ? "Resume" : "Pause", run: () => actions.onPauseToggle!(rabbit) });
  if (actions.onRetire && !rabbit.isMatrixRabbit) items.push({ id: "retire", label: "Retire", run: () => actions.onRetire!(rabbit), separatorBefore: true });
  return items;
}
