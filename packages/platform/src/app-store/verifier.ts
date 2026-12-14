import { Environment, SignedDataVerifier, VerificationException, VerificationStatus } from '@apple/app-store-server-library';
import { resolveMatrixAppStoreProduct, type MatrixAppStoreProduct } from '@matrix-os/contracts';
import { z } from 'zod/v4';
import { logEvent } from '../structured-log.js';
import type { AppStoreEnvironment } from './tables.js';

/** Every App Store call, verification included, is bounded by this (spec 2796). */
export const APP_STORE_CALL_TIMEOUT_MS = 10_000;

export type AppStorePurchaseErrorCode = 'invalid_purchase' | 'unavailable';

/** A refusal whose code is safe to return; the cause stays in server logs. */
export class AppStorePurchaseError extends Error {
  constructor(readonly code: AppStorePurchaseErrorCode, message: string = code) {
    super(message);
    this.name = 'AppStorePurchaseError';
  }
}

/**
 * Bounds an App Store call. The library's own requests (OCSP) cannot be
 * cancelled, so one may outlive the bound; its late result is dropped.
 */
export function withAppStoreTimeout<T>(work: Promise<T>, timeoutMs = APP_STORE_CALL_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new AppStorePurchaseError('unavailable', 'app_store_timeout'));
    }, timeoutMs);
  });
  work.catch((err: unknown) => {
    if (timedOut) logEvent('WARNING', 'app_store.call_failed_after_timeout', { errorName: err instanceof Error ? err.name : typeof err });
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const AppAccountTokenSchema = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/)
  .transform((token) => token.toLowerCase());
const AppleIdSchema = z.string().regex(/^[0-9]{1,32}$/);
const AppleDateSchema = z.number().int().positive().transform((ms) => new Date(ms));
const EnvironmentSchema = z.enum(['Production', 'Sandbox', 'Xcode', 'LocalTesting']);

const DecodedTransactionSchema = z.object({
  transactionId: AppleIdSchema,
  originalTransactionId: AppleIdSchema,
  productId: z.string().max(128),
  type: z.string().max(64),
  inAppOwnershipType: z.literal('PURCHASED'),
  appAccountToken: AppAccountTokenSchema.optional(),
  environment: EnvironmentSchema,
  purchaseDate: AppleDateSchema,
  expiresDate: AppleDateSchema.optional(),
  revocationDate: AppleDateSchema.optional(),
  signedDate: AppleDateSchema,
});

const TYPE_BY_KIND = { plan: 'Auto-Renewable Subscription', credit: 'Consumable' } as const;

export interface VerifiedAppStoreTransaction {
  transactionId: string;
  originalTransactionId: string;
  product: MatrixAppStoreProduct;
  appAccountToken: string | null;
  environment: AppStoreEnvironment;
  purchasedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  signedAt: Date;
}

const NotificationSchema = z.object({
  notificationType: z.string().regex(/^[A-Z_]{1,64}$/),
  subtype: z.string().regex(/^[A-Z_]{1,64}$/).optional(),
  notificationUUID: z.string().uuid(),
  signedDate: AppleDateSchema,
  data: z.object({
    environment: EnvironmentSchema,
    signedTransactionInfo: z.string().min(1).max(16_384).optional(),
  }).optional(),
  summary: z.object({ environment: EnvironmentSchema }).optional(),
});

const RenewalInfoSchema = z.object({
  originalTransactionId: AppleIdSchema,
  autoRenewProductId: z.string().max(128).optional(),
  autoRenewStatus: z.union([z.literal(0), z.literal(1)]).optional(),
  gracePeriodExpiresDate: AppleDateSchema.optional(),
  environment: EnvironmentSchema,
  signedDate: AppleDateSchema,
});

/** A verified App Store Server Notification V2. Its inner transaction is verified on its own. */
export interface VerifiedAppStoreNotification {
  notificationUuid: string;
  type: string;
  subtype: string | null;
  environment: AppStoreEnvironment;
  signedAt: Date;
  signedTransactionInfo: string | null;
}

export interface VerifiedAppStoreRenewalInfo {
  originalTransactionId: string;
  autoRenew: boolean | null;
  renewalProductId: string | null;
  graceExpiresAt: Date | null;
  environment: AppStoreEnvironment;
  signedAt: Date;
}

export interface AppStoreVerifier {
  /** Verifies a StoreKit 2 signed transaction from the app or the App Store Server API. */
  verifyTransaction(signedTransaction: string): Promise<VerifiedAppStoreTransaction>;
  /** Verifies a notification's signed payload: Apple's chain, our bundle and app, and its environment. */
  verifyNotification(signedPayload: string): Promise<VerifiedAppStoreNotification>;
  /** Verifies signed renewal info from the App Store Server API. */
  verifyRenewalInfo(signedRenewalInfo: string): Promise<VerifiedAppStoreRenewalInfo>;
}

function unverifiedPayload(jws: string): Record<string, unknown> | undefined {
  const payload = jws.split('.')[1];
  if (!payload) return undefined;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
  // JSON that is not an object (null, a number, a list) claims nothing.
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return undefined;
  return decoded as Record<string, unknown>;
}

/** The unverified `environment` claim picks the verifier; that verifier then checks it under the signature. */
function claimedEnvironment(jws: string): AppStoreEnvironment | undefined {
  const parsed = EnvironmentSchema.safeParse(unverifiedPayload(jws)?.environment);
  return parsed.success ? parsed.data : undefined;
}

/** A notification carries its environment in `data` or `summary`. */
function claimedNotificationEnvironment(jws: string): AppStoreEnvironment | undefined {
  const payload = unverifiedPayload(jws);
  const nested = (payload?.data ?? payload?.summary) as { environment?: unknown } | undefined;
  const parsed = EnvironmentSchema.safeParse(nested?.environment);
  return parsed.success ? parsed.data : undefined;
}

export function createAppStoreVerifier(options: {
  rootCertificates: Buffer[];
  bundleId: string;
  appAppleId: number;
  allowXcodeEnvironment: boolean;
  /** Revocation (OCSP) and current-date checks. Only tests turn them off. */
  enableOnlineChecks?: boolean;
  timeoutMs?: number;
}): AppStoreVerifier {
  const online = options.enableOnlineChecks ?? true;
  // At most one verifier per environment (four), each with Apple's bounded key cache.
  const verifiers = new Map<AppStoreEnvironment, SignedDataVerifier>();
  const verifierFor = (environment: AppStoreEnvironment): SignedDataVerifier | undefined => {
    if ((environment === 'Xcode' || environment === 'LocalTesting') && !options.allowXcodeEnvironment) return undefined;
    let verifier = verifiers.get(environment);
    if (!verifier) {
      verifier = new SignedDataVerifier(options.rootCertificates, online, environment as Environment,
        options.bundleId, options.appAppleId);
      verifiers.set(environment, verifier);
    }
    return verifier;
  };

  async function decode<T>(
    kind: 'transaction' | 'notification' | 'renewal',
    environment: AppStoreEnvironment | undefined,
    verify: (verifier: SignedDataVerifier) => Promise<T>,
  ): Promise<T> {
    const verifier = environment ? verifierFor(environment) : undefined;
    if (!verifier) {
      logEvent('WARNING', `app_store.${kind}_environment_refused`, { environment: environment ?? 'unknown' });
      throw new AppStorePurchaseError('invalid_purchase');
    }
    try {
      return await withAppStoreTimeout(verify(verifier), options.timeoutMs);
    } catch (err: unknown) {
      if (err instanceof VerificationException) {
        // Apple's revocation check (OCSP) could not be reached: an outage, not a forgery.
        const retryable = err.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE;
        logEvent('WARNING', `app_store.${kind}_verification_failed`, { status: err.status, retryable });
        throw new AppStorePurchaseError(retryable ? 'unavailable' : 'invalid_purchase');
      }
      throw err;
    }
  }

  return {
    async verifyNotification(signedPayload) {
      const decoded = await decode('notification', claimedNotificationEnvironment(signedPayload),
        (verifier) => verifier.verifyAndDecodeNotification(signedPayload));
      const parsed = NotificationSchema.safeParse(decoded);
      const environment = parsed.success ? parsed.data.data?.environment ?? parsed.data.summary?.environment : undefined;
      if (!parsed.success || !environment) {
        logEvent('WARNING', 'app_store.notification_refused', { reason: 'shape' });
        throw new AppStorePurchaseError('invalid_purchase');
      }
      return {
        notificationUuid: parsed.data.notificationUUID.toLowerCase(),
        type: parsed.data.notificationType,
        subtype: parsed.data.subtype ?? null,
        environment,
        signedAt: parsed.data.signedDate,
        signedTransactionInfo: parsed.data.data?.signedTransactionInfo ?? null,
      };
    },
    async verifyRenewalInfo(signedRenewalInfo) {
      const decoded = await decode('renewal', claimedEnvironment(signedRenewalInfo),
        (verifier) => verifier.verifyAndDecodeRenewalInfo(signedRenewalInfo));
      const parsed = RenewalInfoSchema.safeParse(decoded);
      if (!parsed.success) {
        logEvent('WARNING', 'app_store.renewal_refused', { reason: 'shape' });
        throw new AppStorePurchaseError('invalid_purchase');
      }
      return {
        originalTransactionId: parsed.data.originalTransactionId,
        autoRenew: parsed.data.autoRenewStatus === undefined ? null : parsed.data.autoRenewStatus === 1,
        renewalProductId: parsed.data.autoRenewProductId ?? null,
        graceExpiresAt: parsed.data.gracePeriodExpiresDate ?? null,
        environment: parsed.data.environment,
        signedAt: parsed.data.signedDate,
      };
    },
    async verifyTransaction(signedTransaction) {
      const decoded: unknown = await decode('transaction', claimedEnvironment(signedTransaction),
        (verifier) => verifier.verifyAndDecodeTransaction(signedTransaction));
      const parsed = DecodedTransactionSchema.safeParse(decoded);
      const product = parsed.success ? resolveMatrixAppStoreProduct(parsed.data.productId) : undefined;
      // A plan always has an expiry: subscription state is ordered by it.
      if (!parsed.success || !product || TYPE_BY_KIND[product.kind] !== parsed.data.type
        || (product.kind === 'plan' && !parsed.data.expiresDate)) {
        logEvent('WARNING', 'app_store.transaction_refused', { reason: parsed.success ? 'product' : 'shape' });
        throw new AppStorePurchaseError('invalid_purchase');
      }
      const transaction = parsed.data;
      return {
        transactionId: transaction.transactionId,
        originalTransactionId: transaction.originalTransactionId,
        product,
        appAccountToken: transaction.appAccountToken ?? null,
        environment: transaction.environment,
        purchasedAt: transaction.purchaseDate,
        expiresAt: transaction.expiresDate ?? null,
        revokedAt: transaction.revocationDate ?? null,
        signedAt: transaction.signedDate,
      };
    },
  };
}
