import { z } from "zod/v4";

/** WS-9 Desktop events (spec 2787 "Events"). */

export const APPS_CREATED_SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/;

export const AppsCreatedEventSchema = z.object({
  type: z.literal("apps.created"),
  slug: z.string().regex(APPS_CREATED_SLUG),
  path: z.string().min(1).max(2048),
}).strict();

export type AppsCreatedEvent = z.infer<typeof AppsCreatedEventSchema>;

/** How long the "Added to your desktop" toast offers Undo (D-9). */
export const DESKTOP_NEW_APP_UNDO_MS = 5_000;

/** The slug of an app manifest path such as `apps/demo/matrix.json`, or null. */
export function appSlugFromManifestPath(path: string): string | null {
  const match = /^apps\/([^/]+)\/matrix\.json$/.exec(path);
  return match && APPS_CREATED_SLUG.test(match[1]!) ? match[1]! : null;
}
