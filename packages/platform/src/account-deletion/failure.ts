import { errorNameOf } from '../structured-log.js';
import { AccountDeletionConflictError } from './repository.js';
import { AccountDeletionOwnershipError } from './types.js';

/** Fixed labels only: these reach operator logs, so they never carry owner or provider data. */
export type AccountDeletionStage = 'ownership_check' | 'identity_lookup' | 'organization_check' | 'apple_config'
  | 'apple_credential' | 'apple_grant_lookup' | 'apple_grant_check' | 'acceptance' | 'billing_stop';

/** A Clerk answer other than success. The message stays generic; only the HTTP status is kept. */
export class IdentityRequestError extends Error {
  constructor(readonly status: number) { super('Identity cleanup unavailable'); this.name = 'IdentityRequestError'; }
}
export class AccountDeletionStageError extends Error {
  constructor(readonly stage: AccountDeletionStage, cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Account deletion failed', { cause });
    this.name = 'AccountDeletionStageError';
  }
}
/** Names the step that failed. The innermost step wins, and answers meant for the user pass through unchanged. */
export async function atDeletionStage<T>(stage: AccountDeletionStage, work: () => T | Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error: unknown) {
    if (error instanceof AccountDeletionStageError || error instanceof AccountDeletionOwnershipError
      || error instanceof AccountDeletionConflictError) throw error;
    throw new AccountDeletionStageError(stage, error);
  }
}
/** Safe log fields for a failed request: a fixed step label, the error type, and Clerk's HTTP status. */
export function describeDeletionFailure(error: unknown): { stage: AccountDeletionStage | 'unknown'; errorName: string; upstreamStatus?: number } {
  const staged = error instanceof AccountDeletionStageError ? error : undefined;
  const cause = staged ? staged.cause : error;
  return { stage: staged?.stage ?? 'unknown', errorName: errorNameOf(cause),
    ...(cause instanceof IdentityRequestError ? { upstreamStatus: cause.status } : {}) };
}
