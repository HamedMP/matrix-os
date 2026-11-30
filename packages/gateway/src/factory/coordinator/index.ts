/**
 * The factory coordinator (spec 2730, owner A). The integrator builds it with
 * `createFactoryCoordinator`, mounts `routes()` and `handlers()`, and calls
 * `start()` / `stop()` with the gateway lifecycle.
 */
export { createFactoryCoordinator, type FactoryCoordinator, type FactoryCoordinatorOptions } from "./coordinator.js";
export { createRepositoryBoardPort, type ProjectSlugLookup } from "./board.js";
export { createPrincipalAccess } from "./access.js";
export { createStoreThreadsPort } from "./threads-port.js";
export { createFactoryEventHub, type FactoryEventHub, type FactoryEventSubscriber } from "./events.js";
export { classifyMergedOutcome } from "./outcome.js";
export { computeFactoryMetrics } from "./metrics.js";
export { FACTORY_AUTOMATION_RULES, decideCardChange, registerFactoryAutomationRules } from "./automation.js";
export type * from "./types.js";
export { createFactoryBoardEventSource, type FactoryBoardEventSource } from "./board-events.js";
