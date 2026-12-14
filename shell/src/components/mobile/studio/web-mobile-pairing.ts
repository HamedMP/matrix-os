import { computeEnrollmentPath, EnrollmentLookupSchema, type EnrollmentLookup } from "@matrix-os/contracts/mobile";

// swarm-stub: WS-15 platform `/api/auth/compute-enrollments/{lookup,approve,deny}` (spec 2798 §5.2).
// Lookup and Approve send the Clerk owner bearer. Deny also needs a CSRF token whose contract WS-15
// has not specified yet (requests/ws17-ws15-m19-pairing-routes.md).

const PAIRING_TIMEOUT_MS = 10_000;

export class PairingRequestError extends Error {
  constructor(readonly reason: "not_found" | "unavailable" | "signed_out" | "network_mode_mismatch") {
    super(reason === "not_found" ? "Pairing code not found." : reason === "signed_out" ? "No owner session." : reason === "network_mode_mismatch" ? "Network mode mismatch." : "Pairing unavailable.");
    this.name = "PairingRequestError";
  }
}

async function post(origin: string, action: "lookup" | "approve" | "deny", body: { userCode: string; networkMode?: "matrix_headscale" }, ownerToken: string | null, fetchImpl: typeof fetch): Promise<Response> {
  if (!ownerToken) throw new PairingRequestError("signed_out");
  const response = await fetchImpl(`${origin}${computeEnrollmentPath(action)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PAIRING_TIMEOUT_MS),
  });
  if (response.status === 404 || response.status === 410) throw new PairingRequestError("not_found");
  // WS-15: consent missing on a managed request, or sent on an ordinary one; the request stays pending.
  if (response.status === 409) throw new PairingRequestError("network_mode_mismatch");
  if (!response.ok) throw new PairingRequestError("unavailable");
  return response;
}

/** The pending computer behind an 8-character code, for the signed-in owner. */
export async function lookupEnrollment(origin: string, userCode: string, ownerToken: string | null, fetchImpl: typeof fetch = fetch): Promise<EnrollmentLookup> {
  const response = await post(origin, "lookup", { userCode }, ownerToken, fetchImpl);
  const parsed = EnrollmentLookupSchema.safeParse(await response.json());
  if (!parsed.success) throw new PairingRequestError("unavailable");
  return parsed.data;
}

/** Human-only Approve or Deny (spec 2798 §6.2), with the body from `enrollmentDecisionBody` (Approve carries networkMode after consent). */
export async function decideEnrollment(origin: string, decision: "approve" | "deny", body: { userCode: string; networkMode?: "matrix_headscale" }, ownerToken: string | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  await post(origin, decision, body, ownerToken, fetchImpl);
}

/** What the person reads when a pairing request fails. */
export function pairingFailureMessage(failure: unknown, action: "lookup" | "approve" | "deny"): string {
  if (failure instanceof PairingRequestError && failure.reason === "signed_out") return "Pairing needs your Matrix account. Sign in and try again.";
  if (action === "lookup") {
    return failure instanceof PairingRequestError && failure.reason === "not_found"
      ? "Couldn't find that code. Check it on the computer and try again."
      : "Couldn't check that code right now. Try again.";
  }
  if (failure instanceof PairingRequestError && failure.reason === "network_mode_mismatch") return "This request changed on the computer. Check the code again.";
  return action === "approve" ? "Couldn't approve. Try again." : "Couldn't deny. Try again.";
}
