import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { mobileActionProofMessage, type MobileActionDecision } from "@matrix-os/contracts/mobile";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function base64UrlToBuffer(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

/** HMAC-SHA256 over the proof message, base64url without padding (43 chars). */
export function computeDeviceProof(secret: Buffer, tokenHash: string, decision: MobileActionDecision, clientRequestId: string, issuedAt: number): string {
  return createHmac("sha256", secret).update(mobileActionProofMessage(tokenHash, decision, clientRequestId, issuedAt)).digest("base64url");
}

export function verifyDeviceProof(
  secret: Buffer,
  proof: string,
  tokenHash: string,
  decision: MobileActionDecision,
  clientRequestId: string,
  issuedAt: number,
): boolean {
  const expected = Buffer.from(computeDeviceProof(secret, tokenHash, decision, clientRequestId, issuedAt), "base64url");
  const given = Buffer.from(proof, "base64url");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A deterministic UUID from the token hash, so a retried decision reuses its clientRequestId (APR-8). */
export function clientRequestIdForToken(tokenHash: string): string {
  const hex = sha256Hex(`mobile-action:${tokenHash}`).slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
