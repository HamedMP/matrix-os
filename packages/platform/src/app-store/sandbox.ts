import { logEvent } from '../structured-log.js';
import type { AppStoreEnvironment } from './tables.js';

/**
 * Sandbox purchases are free, so production fulfills them only for dedicated
 * test accounts, and a test account never takes real money (spec 2796).
 * Xcode purchases only reach here when the verifier allowed them (local only).
 */
export function appStoreEnvironmentAllowed(
  environment: AppStoreEnvironment,
  clerkUserId: string,
  sandboxAllowlist: ReadonlySet<string>,
): boolean {
  const testAccount = sandboxAllowlist.has(clerkUserId);
  if (environment === 'Sandbox' && !testAccount) {
    logEvent('WARNING', 'app_store.sandbox_purchase_refused', { clerkUserId });
    return false;
  }
  if (environment === 'Production' && testAccount) {
    // Real money was taken on a test account: support refunds it through Apple.
    logEvent('ERROR', 'app_store.production_purchase_on_test_account', { clerkUserId, alert: 'support' });
    return false;
  }
  return true;
}
