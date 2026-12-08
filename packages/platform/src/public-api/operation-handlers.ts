import type { AppOsCallName, AppOsCallReply, AppOsInput } from '@matrix-os/contracts/app-os';

/**
 * Where a domain serves its own platform operations (spec 2773 S7). The
 * platform `/api/v1/<operation>` route validates input with the operation's
 * schema, resolves the owner and checks `studio_v2_api` before calling it, and
 * projects the result through the output schema after.
 */
export type PlatformOperationHandler = (owner: { clerkUserId: string }, input: unknown) => Promise<AppOsCallReply>;

const MAX_HANDLERS = 1_024;
const registry = new Map<AppOsCallName, PlatformOperationHandler>();

export function registerPlatformOperationHandler<N extends AppOsCallName>(
  operation: N,
  handler: (owner: { clerkUserId: string }, input: AppOsInput<N>) => Promise<AppOsCallReply>,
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
