import { QueuedTurnsPanel as SharedQueuedTurnsPanel } from "@matrix-os/ui";
import type { ComponentProps } from "react";

export type { QueuedTurnAction } from "@matrix-os/ui";

/** Electron Desktop placement of the shared queued-turns panel (Figma 5.12 rows: no menu, so no layer to place). */
export function QueuedTurnsPanel(props: ComponentProps<typeof SharedQueuedTurnsPanel>) {
  return <SharedQueuedTurnsPanel {...props} />;
}
