import { EnrollmentLookupSchema, type EnrollmentLookup } from "@matrix-os/contracts/mobile";

import { HOSTED_GATEWAY_URL } from "@/lib/hosted-origin";
import { AuthenticatedRequestError, buildGatewayRequestUrl, fetchAuthenticatedResponse, type RequestToken } from "@/lib/requests/http";

// swarm-stub: WS-15 platform `/api/auth/compute-enrollments/{lookup,approve,deny}` (spec 2798 §5.2).
// Same contract as Web Mobile (shell/src/components/mobile/studio/web-mobile-pairing.ts).

const PAIRING_TIMEOUT_MS = 10_000;
const PAIRING_UNAVAILABLE = "Pairing unavailable.";

export class PairingCodeNotFoundError extends Error {
  constructor() {
    super("Pairing code not found.");
    this.name = "PairingCodeNotFoundError";
  }
}

async function post<T>(path: "lookup" | "approve" | "deny", userCode: string, token: RequestToken, read: (response: Response) => Promise<T>): Promise<T> {
  try {
    return await fetchAuthenticatedResponse({
      url: buildGatewayRequestUrl(HOSTED_GATEWAY_URL, `/api/auth/compute-enrollments/${path}`),
      token,
      errorMessage: PAIRING_UNAVAILABLE,
      timeoutMs: PAIRING_TIMEOUT_MS,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ userCode }),
    }, read);
  } catch (error: unknown) {
    if (error instanceof AuthenticatedRequestError && (error.status === 404 || error.status === 410)) throw new PairingCodeNotFoundError();
    throw error;
  }
}

/** The pending computer behind an 8-character code, for the owner signed in on this phone. */
export function lookupEnrollment(userCode: string, token: RequestToken): Promise<EnrollmentLookup> {
  return post("lookup", userCode, token, async (response) => {
    const parsed = EnrollmentLookupSchema.safeParse(await response.json());
    if (!parsed.success) throw new AuthenticatedRequestError(PAIRING_UNAVAILABLE);
    return parsed.data;
  });
}

/** Human-only Approve or Deny; the screen asks for Face ID or the passcode before Approve. */
export function decideEnrollment(userCode: string, decision: "approve" | "deny", token: RequestToken): Promise<void> {
  return post(decision, userCode, token, async () => undefined);
}
