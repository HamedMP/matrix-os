import { CHATS_ROUTES } from "./classification/chats.js";
import { PEOPLE_ROUTES } from "./classification/people.js";
import { SYSTEM_ROUTES } from "./classification/system.js";
import type { RouteClassification } from "./classification/types.js";
import { WORKSPACE_ROUTES } from "./classification/workspace.js";

export type { RouteClassification } from "./classification/types.js";

/**
 * Every gateway route a first-party client uses, and what it means for apps.
 * A new route needs a line in one of these lists. `exposed` names the operation
 * that covers the route's main use; its other methods may still be planned.
 */
const entries = [...WORKSPACE_ROUTES, ...CHATS_ROUTES, ...SYSTEM_ROUTES, ...PEOPLE_ROUTES]
  .flatMap(({ entry, routes }) => routes.map((route): [string, RouteClassification] => [route, entry]));

export const ROUTE_CLASSIFICATION: Record<string, RouteClassification> = Object.fromEntries(entries);

if (Object.keys(ROUTE_CLASSIFICATION).length !== entries.length) throw new Error("A route is classified twice");
