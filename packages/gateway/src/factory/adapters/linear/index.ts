/**
 * The coordinator's Linear adapter (spec 2730 Stack B layer 2). The integrator
 * registers `handlers` on the deliver route and `threadAdapter` with
 * `FactoryThreads.registerAdapter`. Both share the pending session links.
 */
import type { FactoryDeliverHandlers } from "../../relay/types.js";
import { createLinearActivityClient, type LinearActivityClient } from "./activity-client.js";
import { createLinearIntake, type LinearIntakeDeps, type LinearIntakeStore } from "./intake.js";
import { PendingLinearLinks } from "./links.js";
import type { ThreadChannelAdapter } from "../../threads/types.js";
import { createLinearThreadAdapter, type LinearAdapterStore, type LinearIdentityPort } from "./thread-adapter.js";

export {
  createLinearActivityClient, type LinearActivityClient, type LinearActivityKind, type LinearActivityRequest, type LinearActivityResult,
} from "./activity-client.js";
export {
  createTaskServiceLinearBoard, linearCardRequestId, linearCardTitle, type LinearBoardPort, type LinearCard, type LinearTaskServicePort,
} from "./board-port.js";
export { LINEAR_INTAKE_COPY, createLinearIntake, type LinearInboundMessage, type LinearIntakeDeps } from "./intake.js";
export { PendingLinearLinks } from "./links.js";
export { createLinearThreadAdapter, linearActivityKindFor, type LinearAdapterStore, type LinearIdentityPort } from "./thread-adapter.js";

export interface LinearFactoryAdapter {
  handlers: Pick<FactoryDeliverHandlers, "linear.event">;
  threadAdapter: ThreadChannelAdapter;
  close(): void;
}

export function createLinearFactoryAdapter(deps: Omit<LinearIntakeDeps, "pending" | "activities" | "store"> & {
  store: LinearIntakeStore & LinearAdapterStore;
  activities?: LinearActivityClient;
  platform?: { platformUrl: string; runtimeToken: string; machineId: string; slot: string; fetchImpl?: typeof fetch };
  /** Employee signatures and the run link on Linear sessions. */
  identity?: LinearIdentityPort;
}): LinearFactoryAdapter {
  const activities = deps.activities ?? (deps.platform ? createLinearActivityClient(deps.platform) : null);
  if (!activities) throw new Error("Linear factory adapter needs an activity client or platform settings");
  const pending = new PendingLinearLinks();
  const intake = createLinearIntake({ ...deps, activities, pending });
  return {
    handlers: { "linear.event": intake.handle },
    threadAdapter: createLinearThreadAdapter({
      store: deps.store, activities, pending, receive: (input) => deps.threads.receiveMessage(input), ...(deps.identity ? { identity: deps.identity } : {}),
    }),
    close: () => pending.clear(),
  };
}
