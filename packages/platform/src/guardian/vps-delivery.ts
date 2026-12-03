import type { Dispatcher } from 'undici';
import type { GuardianVpsMessage } from '@matrix-os/contracts/onboarding-guardian';
import { buildPlatformVerificationToken } from '../platform-token.js';

export const GUARDIAN_VPS_MESSAGE_PATH = '/api/guardian/message';
const VPS_DELIVERY_TIMEOUT_MS = 10_000;

export type GuardianVpsDeliveryResult = 'delivered' | 'refused' | 'unreachable';

export interface GuardianVpsDeliveryInput {
  handle: string;
  /** Full gateway URL, built with buildCustomerVpsProxyUrl for the machine. */
  url: string;
  message: GuardianVpsMessage;
  platformSecret: string;
  fetchImpl?: typeof fetch;
  /** The customer-VPS TLS pool; the gateway serves on the machine's public IPv4. */
  dispatcher?: Dispatcher;
}

/**
 * Forwards one Guardian message to the owner's gateway with the per-handle
 * `x-platform-verified` proof. A 409 is the gateway refusing (its own mute or
 * daily-limit mirror); any other failure, timeout or redirect is unreachable.
 */
export async function deliverGuardianMessageToVps(input: GuardianVpsDeliveryInput): Promise<GuardianVpsDeliveryResult> {
  if (!input.platformSecret) return 'unreachable';
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(input.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-platform-verified': buildPlatformVerificationToken(input.handle, input.platformSecret),
        host: 'app.matrix-os.com',
        'x-forwarded-host': 'app.matrix-os.com',
        'x-forwarded-proto': 'https',
      },
      body: JSON.stringify(input.message),
      redirect: 'error',
      signal: AbortSignal.timeout(VPS_DELIVERY_TIMEOUT_MS),
      ...(input.dispatcher ? { dispatcher: input.dispatcher } : {}),
    } as RequestInit);
    await response.body?.cancel();
    if (response.ok) return 'delivered';
    if (response.status === 409) return 'refused';
    console.warn(`[guardian] VPS delivery rejected handle=${input.handle} status=${response.status}`);
    return 'unreachable';
  } catch (err: unknown) {
    console.warn(`[guardian] VPS delivery failed handle=${input.handle}:`, err instanceof Error ? err.name : typeof err);
    return 'unreachable';
  }
}
