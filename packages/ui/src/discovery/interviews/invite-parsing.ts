import { z } from "zod/v4";
import { INTERVIEW_LIMITS } from "@matrix-os/contracts/discovery";

const Email = z.email();

/** Splits pasted addresses (commas, spaces, new lines), lowercases, de-duplicates and reports the invalid ones. */
export function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const tokens = text.split(/[\s,;]+/).map((token) => token.trim().toLowerCase()).filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const token of new Set(tokens)) (Email.safeParse(token).success && token.length <= 254 ? valid : invalid).push(token);
  return { valid: valid.slice(0, INTERVIEW_LIMITS.invitesPerRequestMax), invalid };
}
