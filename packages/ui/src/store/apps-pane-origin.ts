import type { AppOrigin } from "@matrix-os/contracts/store";

/**
 * An Apps pane row's origin from a catalog row: the computer's own `origin` when it sends one, else
 * "system" for an app whose manifest author is "system" (a computer from before the field), else none
 * (counted as the owner's). Spread into the row: `{ ...appsPaneOrigin(app.origin, isSystem) }`.
 */
export function appsPaneOrigin(origin: AppOrigin | undefined, systemByAuthor: boolean): { origin?: AppOrigin } {
  if (origin) return { origin };
  return systemByAuthor ? { origin: "system" } : {};
}
