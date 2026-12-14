import { CHATS_ROUTES } from "./classification/chats.js";
import { PEOPLE_ROUTES } from "./classification/people.js";
import { STUDIO_ROUTES } from "./classification/studio.js";
import { SYSTEM_ROUTES } from "./classification/system.js";
import type { RouteClassification } from "./classification/types.js";
import { WORKSPACE_ROUTES } from "./classification/workspace.js";

export type { RouteClassification } from "./classification/types.js";

/** Splits `"GET DELETE /path"` into one key per method. */
function keys(route: string): string[] {
  const parts = route.split(" ");
  const path = parts.pop()!;
  return parts.map((method) => `${method} ${path}`);
}

/**
 * Every `METHOD /path` behind a gateway route a first-party client uses, and
 * what it means for apps. A new route, or a new method on a listed one, needs
 * an answer in one of these lists.
 */
const entries = [...WORKSPACE_ROUTES, ...CHATS_ROUTES, ...SYSTEM_ROUTES, ...PEOPLE_ROUTES, ...STUDIO_ROUTES]
  .flatMap(({ entry, routes }) => routes.flatMap(keys).map((key): [string, RouteClassification] => [key, entry]));

export const ROUTE_CLASSIFICATION: Record<string, RouteClassification> = Object.fromEntries(entries);

if (Object.keys(ROUTE_CLASSIFICATION).length !== entries.length) throw new Error("A route is classified twice");
