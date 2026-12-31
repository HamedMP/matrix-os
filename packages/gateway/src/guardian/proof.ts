import { createHash, createHmac } from "node:crypto";
import { timingSafeStringEquals } from "../security/timing-safe.js";

/**
 * Positive platform-origin proof for `POST /api/guardian/message` (ruling R33).
 * The browser proxy forwards the same bearer, but it never signs bodies, so a
 * request without this proof cannot come from the platform's Guardian sender.
 *
 *   x-matrix-guardian-proof: <unix seconds>.<hex>
 *   hex = HMAC-SHA256(key = UPGRADE_TOKEN, `guardian-message:${ts}:${sha256hex(rawBody)}`)
 *
 * The platform computes the same value in `packages/platform/src/guardian/vps-delivery.ts`.
 */

export const GUARDIAN_PROOF_HEADER = "x-matrix-guardian-proof";
export const GUARDIAN_PROOF_MAX_SKEW_SECONDS = 300;
const PROOF_PATTERN = /^(\d{1,12})\.([a-f0-9]{64})$/;

export function guardianMessageProof(key: string, ts: number, rawBody: Uint8Array | string): string {
  const bodyHash = createHash("sha256").update(rawBody).digest("hex");
  return createHmac("sha256", key).update(`guardian-message:${ts}:${bodyHash}`).digest("hex");
}

/** True only for a well-formed, fresh proof over these exact body bytes. */
export function verifyGuardianMessageProof(input: {
  header: string | undefined; key: string; rawBody: Uint8Array; nowMs: number;
}): boolean {
  const match = input.header ? PROOF_PATTERN.exec(input.header) : null;
  if (!match) return false;
  const ts = Number(match[1]);
  if (Math.abs(Math.floor(input.nowMs / 1000) - ts) > GUARDIAN_PROOF_MAX_SKEW_SECONDS) return false;
  return timingSafeStringEquals(match[2], guardianMessageProof(input.key, ts, input.rawBody));
}
