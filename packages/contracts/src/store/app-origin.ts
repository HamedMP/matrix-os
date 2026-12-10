/**
 * Where an app in a computer's app catalog (`GET /api/apps`) came from:
 * - "system": Matrix ships it with the computer (manifest author "system").
 * - "store": the Matrix Store installed it, a Made by Matrix starter or a community app. Decided
 *   from what the Store wrote (its install record, its installer's stamp, the gallery's own
 *   manifest), never from the manifest's author text, which a publisher writes.
 * - "owner": anything else, which is what the owner made or put there.
 *
 * Optional on the wire: a computer from before the field does not send it, and a client then has
 * only the author text to go by.
 */
export const APP_ORIGINS = ["system", "store", "owner"] as const;
export type AppOrigin = (typeof APP_ORIGINS)[number];

/** The origin a catalog row carries, or undefined when it has none or the value is not one. */
export function parseAppOrigin(value: unknown): AppOrigin | undefined {
  return typeof value === "string" && (APP_ORIGINS as readonly string[]).includes(value) ? value as AppOrigin : undefined;
}
