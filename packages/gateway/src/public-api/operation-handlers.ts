import type { AppOsCallName, AppOsInput } from "@matrix-os/contracts/app-os";
import type { AppOsOperationHandler } from "../app-os/dispatch.js";

/**
 * Where a domain serves its own operations (spec 2773 S7): one registration
 * per operation, made while the domain mounts its routes. The App OS call path,
 * `POST /api/v1/<operation>` and every `defineApiRoute` path dispatch through
 * it, after the shared input validation, scope check and output projection.
 */
const MAX_HANDLERS = 1_024;
const registry = new Map<AppOsCallName, AppOsOperationHandler>();

export function registerOperationHandler<N extends AppOsCallName>(
  operation: N,
  handler: (principal: Parameters<AppOsOperationHandler>[0], input: AppOsInput<N>) => ReturnType<AppOsOperationHandler>,
): void {
  if (registry.has(operation)) throw new Error(`A handler for ${operation} is already registered`);
  if (registry.size >= MAX_HANDLERS) throw new Error("Too many operation handlers");
  registry.set(operation, handler as AppOsOperationHandler);
}

export function operationHandlerFor(operation: AppOsCallName): AppOsOperationHandler | undefined {
  return registry.get(operation);
}

/** For tests that build more than one gateway in one process. */
export function clearOperationHandlers(): void {
  registry.clear();
}
