import { importPKCS8, SignJWT, type CryptoKey } from 'jose';
import { errorNameOf, logEvent } from '../structured-log.js';
import { AppStoreConfigError } from './config.js';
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

export interface AppStoreApiClient {
  /** Puts the owner's token on the subscription so every later renewal carries it. */
  setAppAccountToken(input: {
    environment: AppStoreApiEnvironment;
    originalTransactionId: string;
    appAccountToken: string;
  }): Promise<void>;
}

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

  async function request(environment: AppStoreApiEnvironment, method: string, path: string, body: unknown): Promise<Response> {
    const response = await send(`${BASE_URL[environment]}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await bearerToken()}`,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? APP_STORE_CALL_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppStoreApiError(response.status);
    }
    return response;
  }

  return {
    async setAppAccountToken({ environment, originalTransactionId, appAccountToken }) {
      const response = await request(environment, 'PUT',
        `/inApps/v1/transactions/${encodeURIComponent(originalTransactionId)}/appAccountToken`,
        { appAccountToken });
      await response.body?.cancel();
    },
  };
}
