import { z } from "zod/v4";
import { INTERVIEW_LIMITS } from "@matrix-os/contracts/discovery";

const Email = z.email();

/** Splits pasted addresses (commas, spaces, new lines), lowercases, de-duplicates and reports the invalid ones. Nothing is dropped. */
export function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const tokens = text.split(/[\s,;]+/).map((token) => token.trim().toLowerCase()).filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const token of new Set(tokens)) (Email.safeParse(token).success && token.length <= 254 ? valid : invalid).push(token);
  return { valid, invalid };
}

/** Requests are bounded (100 people or ids each): split a list into request-sized chunks. */
export function chunks<T>(items: readonly T[], size: number = INTERVIEW_LIMITS.invitesPerRequestMax): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
