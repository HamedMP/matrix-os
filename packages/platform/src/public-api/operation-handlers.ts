import type { AppOsCallName, AppOsCallReply, AppOsInput } from '@matrix-os/contracts/app-os';
import type { StudioV2Flag } from '@matrix-os/contracts/public-api';

/** The caller: the owner and their resolved Studio v2 flags, so a handler can answer `unavailable` while its flag is off. */
export interface PlatformOperationOwner { clerkUserId: string; flags: Readonly<Record<StudioV2Flag, boolean>> }

/**
 * Where a domain serves its own platform operations (spec 2773 S7). The
 * platform `/api/v1/<operation>` route validates input with the operation's
 * schema, resolves the owner and checks `studio_v2_api` before calling it, and
 * projects the result through the output schema after.
 */
export type PlatformOperationHandler = (owner: PlatformOperationOwner, input: unknown) => Promise<AppOsCallReply>;

const MAX_HANDLERS = 1_024;
const registry = new Map<AppOsCallName, PlatformOperationHandler>();
let startupOwner: symbol | undefined;

/** A Platform server owns its registrations until startup fails or HTTP shutdown drains. */
export function claimPlatformOperationHandlers(): () => Promise<void> {
  if (startupOwner || registry.size > 0) throw new Error('Platform operation handlers are already owned');
  const owner = Symbol('platform operations');
  startupOwner = owner;
  return async () => {
    if (startupOwner !== owner) return;
    registry.clear();
    startupOwner = undefined;
  };
}

export function registerPlatformOperationHandler<N extends AppOsCallName>(
  operation: N,
  handler: (owner: PlatformOperationOwner, input: AppOsInput<N>) => Promise<AppOsCallReply>,
): void {
  if (registry.has(operation)) throw new Error(`A platform handler for ${operation} is already registered`);
  if (registry.size >= MAX_HANDLERS) throw new Error('Too many platform operation handlers');
  registry.set(operation, handler as PlatformOperationHandler);
}

export function platformOperationHandlerFor(operation: AppOsCallName): PlatformOperationHandler | undefined {
  return registry.get(operation);
}

export function clearPlatformOperationHandlers(): void {
  registry.clear();
}
