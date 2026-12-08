import { EnrollmentLookupSchema, type EnrollmentLookup } from "@matrix-os/contracts/mobile";

// swarm-stub: WS-15 platform `/api/auth/compute-enrollments/{lookup,approve,deny}` (spec 2798 §5.2).
// Until the platform serves them every call fails, and the screen says it could not find the code.

const PAIRING_TIMEOUT_MS = 10_000;

export class PairingRequestError extends Error {
  constructor(readonly reason: "not_found" | "unavailable") {
    super(reason === "not_found" ? "Pairing code not found." : "Pairing unavailable.");
    this.name = "PairingRequestError";
  }
}

async function post(origin: string, path: string, userCode: string, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(`${origin}/api/auth/compute-enrollments/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ userCode }),
    signal: AbortSignal.timeout(PAIRING_TIMEOUT_MS),
  });
}

/** The pending computer behind an 8-character code (owner session on the platform origin). */
export async function lookupEnrollment(origin: string, userCode: string, fetchImpl: typeof fetch = fetch): Promise<EnrollmentLookup> {
  const response = await post(origin, "lookup", userCode, fetchImpl);
  if (response.status === 404 || response.status === 410) throw new PairingRequestError("not_found");
  if (!response.ok) throw new PairingRequestError("unavailable");
  const parsed = EnrollmentLookupSchema.safeParse(await response.json());
  if (!parsed.success) throw new PairingRequestError("unavailable");
  return parsed.data;
}

/** Human-only Approve or Deny (spec 2798 §6.2). */
export async function decideEnrollment(origin: string, userCode: string, decision: "approve" | "deny", fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await post(origin, decision, userCode, fetchImpl);
  if (response.status === 404 || response.status === 410) throw new PairingRequestError("not_found");
  if (!response.ok) throw new PairingRequestError("unavailable");
}
