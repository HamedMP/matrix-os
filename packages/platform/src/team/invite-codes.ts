/**
 * Invite codes (spec 2789 §9 "Invite codes"): 128-bit random, base62, 22
 * characters. Only the SHA-256 is stored; lookups go by hash, so the code is
 * never compared as a string and never logged.
 */
import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const INVITE_CODE_LENGTH = 22;
export const InviteCodePattern = /^[0-9A-Za-z]{22}$/;

export function generateInviteCode(): string {
  let value = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let code = "";
  for (let index = 0; index < INVITE_CODE_LENGTH; index += 1) {
    code = ALPHABET[Number(value % 62n)]! + code;
    value /= 62n;
  }
  return code;
}

export function hashInviteCode(code: string): Buffer {
  return createHash("sha256").update(code, "utf8").digest();
}

export function isInviteCode(value: unknown): value is string {
  return typeof value === "string" && InviteCodePattern.test(value);
}

/** "Link nw-7Hq2": the first two letters of the org slug, then the code's first four characters. */
export function inviteLinkLabel(organizationSlug: string, codePreview: string): string {
  const prefix = organizationSlug.replace(/[^a-z0-9]/gi, "").slice(0, 2).toLowerCase() || "org";
  return `Link ${prefix}-${codePreview}`;
}

export function joinUrl(appOrigin: string, code: string): string {
  return new URL(`/join/${code}`, appOrigin).toString();
}
