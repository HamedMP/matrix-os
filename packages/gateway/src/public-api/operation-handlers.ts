import type { AppOsCallName, AppOsCallReply, AppOsInput } from "@matrix-os/contracts/app-os";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import type { AppOsOperationHandler } from "../app-os/dispatch.js";
import type { RequestPrincipal } from "../request-principal.js";

/** What a domain handler gets besides its input: the flag gate, so it can answer `unavailable` while its flag is off. */
export interface OperationContext {
  isEnabled(flag: StudioV2Flag): Promise<boolean>;
}
export type DomainOperationHandler = (principal: RequestPrincipal, input: unknown, context: OperationContext) => Promise<AppOsCallReply>;

/**
 * Where a domain serves its own operations (spec 2773 S7): one registration
 * per operation, made while the domain mounts its routes. The App OS call path,
 * `POST /api/v1/<operation>` and every `defineApiRoute` path dispatch through
 * it, after the shared input validation, scope check and output projection.
 */
const MAX_HANDLERS = 1_024;
const registry = new Map<AppOsCallName, DomainOperationHandler>();

export function registerOperationHandler<N extends AppOsCallName>(
  operation: N,
  handler: (principal: RequestPrincipal, input: AppOsInput<N>, context: OperationContext) => Promise<AppOsCallReply>,
): void {
  if (registry.has(operation)) throw new Error(`A handler for ${operation} is already registered`);
  if (registry.size >= MAX_HANDLERS) throw new Error("Too many operation handlers");
  registry.set(operation, handler as DomainOperationHandler);
}

/** The dispatcher's lookup, with the context bound. */
export function createOperationHandlerLookup(context: OperationContext): (operation: AppOsCallName) => AppOsOperationHandler | undefined {
  return (operation) => {
    const handler = registry.get(operation);
    return handler && ((principal, input) => handler(principal, input, context));
  };
}

/** For tests that build more than one gateway in one process. */
export function clearOperationHandlers(): void {
  registry.clear();
}
