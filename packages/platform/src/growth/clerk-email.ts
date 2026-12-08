import { z } from 'zod/v4';

/**
 * Reads an owner's verified primary email from the Clerk Backend API (spec
 * 2793 R-WL-2). Called before any transaction; 10 s timeout; the address is
 * never logged and is only used to compute the HMAC and show it read-only.
 */
export interface VerifiedEmailReader {
  /** The verified primary email, `null` when the owner has none, or throws `GrowthUnavailable`. */
  read(clerkUserId: string): Promise<string | null>;
}

export class GrowthUnavailable extends Error {
  constructor() { super('growth dependency unavailable'); this.name = 'GrowthUnavailable'; }
}

const CLERK_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const ClerkUserSchema = z.object({
  primary_email_address_id: z.string().max(200).nullable().optional(),
  email_addresses: z.array(z.object({
    id: z.string().max(200),
    email_address: z.email().max(254),
    verification: z.object({ status: z.string().max(32) }).nullable().optional(),
  })).max(100),
});

export function createClerkVerifiedEmailReader(input: { secretKey: string; fetchImpl?: typeof fetch; timeoutMs?: number }): VerifiedEmailReader {
  const doFetch = input.fetchImpl ?? fetch;
  return {
    async read(clerkUserId) {
      let response: Response;
      try {
        response = await doFetch(`https://api.clerk.com/v1/users/${encodeURIComponent(clerkUserId)}`, {
          headers: { authorization: `Bearer ${input.secretKey}`, accept: 'application/json' },
          signal: AbortSignal.timeout(input.timeoutMs ?? CLERK_TIMEOUT_MS),
        });
      } catch (error: unknown) {
        console.warn('[growth] Clerk user read failed', error instanceof Error ? error.name : 'unknown');
        throw new GrowthUnavailable();
      }
      if (!response.ok) {
        console.warn('[growth] Clerk user read refused', response.status);
        throw new GrowthUnavailable();
      }
      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new GrowthUnavailable();
      let json: unknown;
      try { json = JSON.parse(text); } catch (error: unknown) {
        console.warn('[growth] Clerk user response unreadable', error instanceof Error ? error.name : 'unknown');
        throw new GrowthUnavailable();
      }
      const parsed = ClerkUserSchema.safeParse(json);
      if (!parsed.success) throw new GrowthUnavailable();
      const primary = parsed.data.email_addresses.find((email) => email.id === parsed.data.primary_email_address_id);
      return primary && primary.verification?.status === 'verified' ? primary.email_address : null;
    },
  };
}

/** Partially masks an address for display: `a***@example.com`. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  return `${email[0]}***${email.slice(at)}`;
}
