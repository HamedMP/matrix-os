import { importPKCS8, SignJWT, type CryptoKey } from 'jose';
import { errorNameOf, logEvent } from '../structured-log.js';
import { AppStoreConfigError } from './config.js';
import { z } from 'zod/v4';
import { APP_STORE_CALL_TIMEOUT_MS } from './verifier.js';

/**
 * A thin App Store Server API client (spec 2796). Apple's library client sets
 * no request timeout and takes no fetch, so this signs the API token with
 * `jose` (already a platform dependency) and bounds every request with
 * `AbortSignal.timeout`. Responses are never returned to owners.
 */
export class AppStoreApiError extends Error {
  constructor(readonly status: number) {
    super(`App Store Server API answered ${status}`);
    this.name = 'AppStoreApiError';
  }
}

export type AppStoreApiEnvironment = 'Production' | 'Sandbox';

/** One subscription's latest state, as Apple signed it when asked. */
export interface AppStoreSubscriptionStatusEntry {
  originalTransactionId: string;
  status: number;
  signedTransactionInfo: string;
  signedRenewalInfo: string;
}

export interface AppStoreApiClient {
  /** Puts the owner's token on the subscription so every later renewal carries it. */
  setAppAccountToken(input: {
    environment: AppStoreApiEnvironment;
    originalTransactionId: string;
    appAccountToken: string;
  }): Promise<void>;
  /** Get All Subscription Statuses; an empty list when Apple has no such subscription. */
  getAllSubscriptionStatuses(input: {
    environment: AppStoreApiEnvironment;
    originalTransactionId: string;
  }): Promise<AppStoreSubscriptionStatusEntry[]>;
  /** Get Transaction Info: the signed transaction as Apple holds it now. */
  getTransactionInfo(input: { environment: AppStoreApiEnvironment; transactionId: string }): Promise<string>;
  /** One page of Get Notification History. */
  getNotificationHistory(input: {
    environment: AppStoreApiEnvironment;
    startDate: Date;
    endDate: Date;
    /** Only notifications Apple failed to deliver to us. */
    onlyFailures?: boolean;
    paginationToken?: string;
  }): Promise<{ signedPayloads: string[]; paginationToken: string | null }>;
}

const SignedData = z.string().min(1).max(16_384);
const StatusResponseSchema = z.object({
  data: z.array(z.object({
    lastTransactions: z.array(z.object({
      originalTransactionId: z.string().regex(/^[0-9]{1,32}$/),
      status: z.number().int(),
      signedTransactionInfo: SignedData,
      signedRenewalInfo: SignedData,
    })).max(50),
  })).max(20),
});
const TransactionInfoSchema = z.object({ signedTransactionInfo: SignedData });
const HistoryResponseSchema = z.object({
  notificationHistory: z.array(z.object({ signedPayload: z.string().min(1).max(60_000) })).max(100),
  hasMore: z.boolean().optional(),
  paginationToken: z.string().max(1024).optional(),
});
const MAX_RESPONSE_BYTES = 1_000_000;

const BASE_URL: Record<AppStoreApiEnvironment, string> = {
  Production: 'https://api.storekit.apple.com',
  Sandbox: 'https://api.storekit-sandbox.apple.com',
};
const TOKEN_LIFETIME_SECONDS = 300;

/**
 * Imports the API key once, at startup: Apple issues a P-256 key in PKCS #8,
 * and any other key fails here rather than at an owner's first Restore.
 */
export async function importAppStoreApiKey(privateKeyPem: string): Promise<CryptoKey> {
  try {
    return await importPKCS8(privateKeyPem, 'ES256');
  } catch (err: unknown) {
    logEvent('ERROR', 'app_store.api_key_rejected', { errorName: errorNameOf(err) });
    throw new AppStoreConfigError('App Store purchases are enabled but misconfigured: APP_STORE_SERVER_API_KEY');
  }
}

export function createAppStoreApiClient(options: {
  /** From `importAppStoreApiKey`. */
  signingKey: CryptoKey;
  keyId: string;
  issuerId: string;
  bundleId: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): AppStoreApiClient {
  const send = options.fetch ?? fetch;

  async function bearerToken(): Promise<string> {
    const issuedAt = Math.floor(Date.now() / 1000);
    return new SignJWT({ bid: options.bundleId })
      .setProtectedHeader({ alg: 'ES256', kid: options.keyId, typ: 'JWT' })
      .setIssuer(options.issuerId)
      .setAudience('appstoreconnect-v1')
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + TOKEN_LIFETIME_SECONDS)
      .sign(options.signingKey);
  }

  async function request(environment: AppStoreApiEnvironment, method: string, path: string, body?: unknown): Promise<Response> {
    const response = await send(`${BASE_URL[environment]}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await bearerToken()}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(options.timeoutMs ?? APP_STORE_CALL_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppStoreApiError(response.status);
    }
    return response;
  }

  async function readJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new AppStoreApiError(502);
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new AppStoreApiError(502);
    return parsed.data;
  }

  return {
    async setAppAccountToken({ environment, originalTransactionId, appAccountToken }) {
      const response = await request(environment, 'PUT',
        `/inApps/v1/transactions/${encodeURIComponent(originalTransactionId)}/appAccountToken`,
        { appAccountToken });
      await response.body?.cancel();
    },
    async getAllSubscriptionStatuses({ environment, originalTransactionId }) {
      let response: Response;
      try {
        response = await request(environment, 'GET', `/inApps/v1/subscriptions/${encodeURIComponent(originalTransactionId)}`);
      } catch (err: unknown) {
        if (err instanceof AppStoreApiError && err.status === 404) return [];
        throw err;
      }
      const parsed = await readJson(response, StatusResponseSchema);
      return parsed.data.flatMap((group) => group.lastTransactions);
    },
    async getTransactionInfo({ environment, transactionId }) {
      const response = await request(environment, 'GET', `/inApps/v1/transactions/${encodeURIComponent(transactionId)}`);
      return (await readJson(response, TransactionInfoSchema)).signedTransactionInfo;
    },
    async getNotificationHistory({ environment, startDate, endDate, onlyFailures, paginationToken }) {
      const query = paginationToken ? `?paginationToken=${encodeURIComponent(paginationToken)}` : '';
      const response = await request(environment, 'POST', `/inApps/v1/notifications/history${query}`,
        { startDate: startDate.getTime(), endDate: endDate.getTime(), ...(onlyFailures ? { onlyFailures: true } : {}) });
      const parsed = await readJson(response, HistoryResponseSchema);
      return {
        signedPayloads: parsed.notificationHistory.map((entry) => entry.signedPayload),
        paginationToken: parsed.hasMore && parsed.paginationToken ? parsed.paginationToken : null,
      };
    },
  };
}
