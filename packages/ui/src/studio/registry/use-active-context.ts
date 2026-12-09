import { useSyncExternalStore } from "react";
import { getActiveContext, subscribeActiveContext, type ActiveContext } from "./top-bar-slots.js";

/** The focused computer, project and tab in Studio (interfaces: WS-3 → WS-14). */
export function useActiveContext(): ActiveContext {
  return useSyncExternalStore(subscribeActiveContext, getActiveContext, getActiveContext);
}
