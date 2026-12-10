import type { ReadMissionGoalWorkers } from "@matrix-os/contracts/mission-goal-workers";
import type { ReadPermittedPlacements } from "@matrix-os/contracts/mission-placements";
import type { AppOsCallName, AppOsCallReply, AppOsInput } from "@matrix-os/contracts/app-os";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import type { AppOsOperationHandler } from "../app-os/dispatch.js";
import type { RequestPrincipal } from "../request-principal.js";

/**
 * Who is calling: the owner (owner sessions and access tokens on the public API) or an installed
 * app or view through App OS, which may only reach what belongs to it (Codex P0 on views.state).
 */
export type OperationCaller = { kind: "owner" } | { kind: "app"; identity: string; binding: string };

/** What a domain handler gets besides its input: the flag gate, so it can answer `unavailable` while its flag is off, and the caller. */
export interface OperationContext {
  isEnabled(flag: StudioV2Flag): Promise<boolean>;
  caller: OperationCaller;
  readPermittedPlacements?: ReadPermittedPlacements;
  readMissionGoalWorkers?: ReadMissionGoalWorkers;
  /** Aborted when the public API request disconnects or reaches its deadline. */
  signal?: AbortSignal;
}

/** The public API's stand-in app for owner and token calls (routes.ts OWNER_APP). */
export const OWNER_APP_BINDING = "owner";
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
): () => void {
  if (registry.has(operation)) throw new Error(`A handler for ${operation} is already registered`);
  if (registry.size >= MAX_HANDLERS) throw new Error("Too many operation handlers");
  const registered = handler as DomainOperationHandler;
  registry.set(operation, registered);
  return () => {
    if (registry.get(operation) === registered) registry.delete(operation);
  };
}

/** The dispatcher's lookup, with the flag gate bound and the caller taken from each call's app. */
export function createOperationHandlerLookup(context: Pick<OperationContext, "isEnabled">): (operation: AppOsCallName) => AppOsOperationHandler | undefined {
  return (operation) => {
    const handler = registry.get(operation);
    return handler && ((principal, input, app, signal, readPermittedPlacements, readMissionGoalWorkers) => handler(principal, input, {
      ...context,
      caller: !app || app.binding === OWNER_APP_BINDING ? { kind: "owner" } : { kind: "app", identity: app.identity, binding: app.binding },
      signal,
      ...(readMissionGoalWorkers ? { readMissionGoalWorkers } : {}),
      ...(readPermittedPlacements ? { readPermittedPlacements } : {}),
    }));
  };
}

/** For tests that build more than one gateway in one process. */
export function clearOperationHandlers(): void {
  registry.clear();
}
