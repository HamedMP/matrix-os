import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ROUTE_TICKET_TTL_MS } from "@matrix-os/contracts";

const MAX_TICKETS = 256;

function hash(ticket: string): Buffer {
  return createHash("sha256").update(ticket).digest();
}

/**
 * Single-use route tickets (spec 2787 C2): minted for the owner over an
 * authenticated request, valid for 60 s, stored only as a SHA-256 hash and
 * compared in constant time. The map is capped and swept.
 */
export function createRouteTickets(now: () => number = Date.now) {
  const tickets = new Map<string, { digest: Buffer; ownerId: string; expiresAt: number }>();

  function sweep(): void {
    const time = now();
    for (const [key, entry] of tickets) if (entry.expiresAt <= time) tickets.delete(key);
  }

  return {
    mint(ownerId: string): { ticket: string; expiresAt: number } {
      sweep();
      while (tickets.size >= MAX_TICKETS) {
        const oldest = tickets.keys().next().value;
        if (oldest === undefined) break;
        tickets.delete(oldest);
      }
      const ticket = randomBytes(32).toString("base64url");
      const digest = hash(ticket);
      const expiresAt = now() + ROUTE_TICKET_TTL_MS;
      tickets.set(digest.toString("hex"), { digest, ownerId, expiresAt });
      return { ticket, expiresAt };
    },
    /** The owner the ticket was minted for, once; null when unknown, used or expired. */
    redeem(ticket: string): string | null {
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(ticket)) return null;
      const digest = hash(ticket);
      const entry = tickets.get(digest.toString("hex"));
      if (!entry || !timingSafeEqual(entry.digest, digest)) return null;
      tickets.delete(digest.toString("hex"));
      return entry.expiresAt > now() ? entry.ownerId : null;
    },
    size: () => tickets.size,
  };
}
