import type { PipedreamConnectClient } from './pipedream.js';
import { isNativeGmailAccount } from './native-gmail/request.js';
import { isWorkspaceAccountId } from './google-workspace/types.js';

/** Execute an authorized action separately from connector inventory and consent management. */
export type IntegrationActionTransport = Pick<PipedreamConnectClient,
  'proxyGet' | 'proxyPost' | 'proxyPut' | 'proxyPatch' | 'proxyDelete' | 'runAction' | 'callAction'
  | 'boundedFinanceAction' | 'boundedManagedAction' | 'readDriveFile' | 'boundedGmailGet' | 'boundedGmailLabels'
  | 'deleteUnusedGmailLabel'>;

export interface IntegrationActionTransports {
  pipedream?: PipedreamConnectClient;
  nativeGmailTransport?: IntegrationActionTransport;
}

/** Stored account identity decides transport. Legacy callers may still inject a combined transport. */
export function selectIntegrationActionTransport(options: IntegrationActionTransports,
  account: { service: string; pipedream_account_id: string }): IntegrationActionTransport | undefined {
  if (isWorkspaceAccountId(account.pipedream_account_id)) return undefined;
  if (!isNativeGmailAccount(account.pipedream_account_id)) return options.pipedream;
  return account.service === 'gmail' ? options.nativeGmailTransport ?? options.pipedream : undefined;
}
