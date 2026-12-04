import { isNativeGmailAccount } from './native-gmail/request.js';
import { INTEGRATION_RECONNECT_REQUIRED } from '@matrix-os/contracts';

export interface LegacyGmailRetirement {
  isLegacyGmailRetired?: (userId: string) => Promise<boolean>;
}

export const LEGACY_GMAIL_RECONNECT = {
  error: 'Connect this Gmail account with Matrix to use it again.',
  code: 'gmail_legacy_retired',
};

export function isNativeGmailConnection(account: { service: string; pipedream_account_id: string }): boolean {
  return account.service === 'gmail' && isNativeGmailAccount(account.pipedream_account_id);
}

export function isLegacyGmailConnection(account: { service: string; pipedream_account_id?: string }): boolean {
  return account.service === 'gmail' && Boolean(account.pipedream_account_id && !isNativeGmailAccount(account.pipedream_account_id));
}

export function integrationStatusAfterGmailRetirement(account: { service: string; status: string; pipedream_account_id?: string }, retired: boolean): string {
  return retired && account.status !== 'revoked' && isLegacyGmailConnection(account) ? INTEGRATION_RECONNECT_REQUIRED : account.status;
}
