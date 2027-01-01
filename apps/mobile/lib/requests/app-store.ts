import {
  MATRIX_APP_STORE_ERROR_CODES,
  MATRIX_APP_STORE_RUNTIME_SLOT,
  MATRIX_APP_STORE_TRANSACTION_STATUSES,
  MatrixAppStoreIntentAnswerSchema,
  MatrixAppStoreRefusalSchema,
  MatrixAppStoreReleaseAnswerSchema,
  MatrixAppStoreRestoreAnswerSchema,
  MatrixAppStoreTransactionAnswerSchema,
  MatrixBillingStatusV3Schema,
  type MatrixAppStoreErrorCode,
  type MatrixAppStoreIntent,
  type MatrixAppStoreIntentRequest,
  type MatrixAppStoreRestoreRequest,
  type MatrixAppStoreRestoreResult,
  type MatrixAppStoreTransactionRequest,
  type MatrixAppStoreTransactionStatus,
  type MatrixBillingStatusV3,
  type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

import { HOSTED_GATEWAY_URL } from "@/lib/storage";
import { AuthenticatedRequestError, fetchAuthenticatedJson, fetchAuthenticatedResponse, type RequestToken } from "./http";

/** A refusal code the app knows, or `unknown` for one it does not (the generic 6.5 message). */
export type AppStoreFailureCode = MatrixAppStoreErrorCode | "unknown";
/** `unanswered`: no refusal came back (offline, timed out, a proxy error), so the platform may have acted. */
export type AppStoreAnswer<T> = { ok: true; value: T } | { ok: false; code: AppStoreFailureCode; unanswered?: true };
/** A transaction status this build knows, or `unknown` for one a newer server added. */
export type AppStoreTransactionStatus = MatrixAppStoreTransactionStatus | "unknown";

const ERROR_MESSAGE = "Purchase unavailable. Try again.";
/** Statuses the App Store routes answer with a refusal code (route-helpers.ts). */
const REFUSAL_STATUSES = [400, 409, 429, 503] as const;
const KNOWN_CODES: ReadonlySet<string> = new Set(MATRIX_APP_STORE_ERROR_CODES);
const KNOWN_STATUSES: ReadonlySet<string> = new Set(MATRIX_APP_STORE_TRANSACTION_STATUSES);
const RegionAnswerSchema = z.looseObject({ regionSlug: z.string().min(1).max(64) });

/**
 * Status v3: the `app_store` source, `canPurchaseInApp`, what the app may sell
 * and the plan the next renewal moves to. A platform from before v3 refuses
 * the version, so it is asked for v2, which names no such plan.
 */
export async function fetchAppStoreBillingStatus(token: RequestToken): Promise<MatrixBillingStatusV3> {
  try {
    return await readBillingStatus(token, "3");
  } catch (error: unknown) {
    if (!(error instanceof AuthenticatedRequestError) || error.status !== 400) throw error;
    return readBillingStatus(token, "2");
  }
}

function readBillingStatus(token: RequestToken, version: "2" | "3"): Promise<MatrixBillingStatusV3> {
  const url = new URL(`${HOSTED_GATEWAY_URL}/billing/status`);
  url.searchParams.set("runtimeSlot", MATRIX_APP_STORE_RUNTIME_SLOT);
  url.searchParams.set("trialOfferVersion", "2");
  url.searchParams.set("entitlementSourceVersion", version);
  return fetchAuthenticatedJson({
    url: url.toString(),
    token,
    schema: MatrixBillingStatusV3Schema,
    errorMessage: "Billing information unavailable. Try again.",
  });
}

export async function createAppStoreIntent(token: RequestToken, request: MatrixAppStoreIntentRequest): Promise<AppStoreAnswer<MatrixAppStoreIntent>> {
  const answer = await postAppStore(token, "intents", request, MatrixAppStoreIntentAnswerSchema);
  if (!answer.ok) return answer;
  const { intentId, productId, appAccountToken } = answer.value;
  return { ok: true, value: { intentId, productId, appAccountToken } };
}

export async function postAppStoreTransaction(
  token: RequestToken,
  request: MatrixAppStoreTransactionRequest,
): Promise<AppStoreAnswer<{ status: AppStoreTransactionStatus }>> {
  const answer = await postAppStore(token, "transactions", request, MatrixAppStoreTransactionAnswerSchema);
  if (!answer.ok) return answer;
  const { status } = answer.value;
  return { ok: true, value: { status: KNOWN_STATUSES.has(status) ? status as MatrixAppStoreTransactionStatus : "unknown" } };
}

export async function restoreAppStoreTransactions(
  token: RequestToken,
  request: MatrixAppStoreRestoreRequest,
): Promise<AppStoreAnswer<MatrixAppStoreRestoreResult>> {
  const answer = await postAppStore(token, "restore", request, MatrixAppStoreRestoreAnswerSchema);
  if (!answer.ok) return answer;
  const { restored, linkedElsewhere, nothingFound, pending, notApplied, unclaimed } = answer.value;
  return { ok: true, value: { restored, linkedElsewhere, nothingFound, pending, notApplied, unclaimed } };
}

/**
 * Gives back the plan intent this device holds, once StoreKit proved nothing
 * was bought with it, so another purchase or the free plan can start. `false`
 * when it was no longer outstanding (fulfilled, replaced or expired).
 */
export async function releaseAppStoreIntent(
  token: RequestToken,
  intentId: string,
): Promise<AppStoreAnswer<{ released: boolean; reopenedIntentId: string | null }>> {
  const answer = await postAppStore(token, "intents/release", { intentId }, MatrixAppStoreReleaseAnswerSchema);
  return answer.ok ? { ok: true, value: { released: answer.value.released, reopenedIntentId: answer.value.reopenedIntentId } } : answer;
}

/**
 * 6.1's region step, for an App Store plan that reached the server without one
 * (bought on another device, or after its intent expired). The first region
 * chosen stands, so a second call is harmless.
 */
export async function chooseAppStoreRegion(token: RequestToken, regionSlug: MatrixHostedBillingRegionSlug): Promise<AppStoreAnswer<null>> {
  const answer = await postAppStore(token, "region", { regionSlug }, RegionAnswerSchema);
  return answer.ok ? { ok: true, value: null } : answer;
}

/**
 * Posts to an App Store route. A refusal (an answer naming its code) answers
 * that code, or `unknown` for a code this build does not know. Anything else
 * answers `unavailable`, so the caller tries again: no answer (offline, timed
 * out), a server error such as a 500 or a 502 from a proxy, or an answer with
 * no code. Apple may already have charged, so none of those may read as
 * final. Nothing from a body is shown.
 */
async function postAppStore<T>(
  token: RequestToken,
  route: "intents" | "intents/release" | "transactions" | "restore" | "region",
  body: unknown,
  schema: { parse(value: unknown): T },
): Promise<AppStoreAnswer<T>> {
  try {
    return await fetchAuthenticatedResponse(
      {
        url: `${HOSTED_GATEWAY_URL}/billing/app-store/${route}`,
        token,
        errorMessage: ERROR_MESSAGE,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        expectedStatuses: REFUSAL_STATUSES,
      },
      async (response): Promise<AppStoreAnswer<T>> => {
        if (response.ok) return { ok: true, value: schema.parse(await response.json()) };
        const refusal = MatrixAppStoreRefusalSchema.safeParse(await response.json());
        if (!refusal.success) return { ok: false, code: "unavailable", unanswered: true };
        return { ok: false, code: KNOWN_CODES.has(refusal.data.code) ? refusal.data.code as MatrixAppStoreErrorCode : "unknown" };
      },
    );
  } catch (error: unknown) {
    // No answer, a status outside REFUSAL_STATUSES (a 500, a 502 from a proxy) or a body this build cannot read.
    console.warn("[mobile] app store request unanswered", error instanceof Error ? error.name : "unknown");
    return { ok: false, code: "unavailable", unanswered: true };
  }
}
