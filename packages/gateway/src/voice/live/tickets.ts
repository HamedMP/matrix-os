import { randomBytes } from "node:crypto";
import { VOICE_SESSION_LIMITS, type CreateVoiceSessionRequest, type VoicePersonaId } from "@matrix-os/contracts/voice-session";

export const MAX_VOICE_TICKETS = 64;

export interface VoiceTicketGrant {
  /** The principal the ticket was issued to: the computer's owner, or the respondent of a respondent grant. */
  ownerId: string;
  sessionId: string;
  epoch: number;
  request: CreateVoiceSessionRequest;
  /** The owner's saved "Interrupt by speaking" choice when the ticket was issued; absent when unknown. */
  interruptBySpeaking?: boolean;
  /**
   * Set only by the host-internal `openForRespondent`: the holder is an interview
   * respondent the caller authorized and need not own the computer. Never set from
   * an HTTP route.
   */
  respondent?: true;
  /**
   * What a respondent grant's issuer chose for the session: its voice and its length,
   * already capped at the general limit. The language is `request.locale`. The
   * client's start frame cannot change any of them.
   */
  persona?: VoicePersonaId;
  maxSessionMs?: number;
}

/**
 * Single-use session tickets: 256 random bits, bound to the principal, the session
 * and its epoch, valid 60 s. The map is capped at 64 (oldest evicted) and swept.
 * A ticket is consumed by its first use, valid or not for the caller.
 */
export function createVoiceTicketStore({ ttlMs = VOICE_SESSION_LIMITS.ticketTtlMs, max = MAX_VOICE_TICKETS, now = Date.now }: { ttlMs?: number; max?: number; now?: () => number } = {}) {
  const tickets = new Map<string, VoiceTicketGrant & { expiresAt: number }>();
  const sweep = () => {
    const at = now();
    for (const [ticket, grant] of tickets) if (grant.expiresAt <= at) tickets.delete(ticket);
  };
  return {
    issue(grant: VoiceTicketGrant): string {
      sweep();
      while (tickets.size >= max) {
        const oldest = tickets.keys().next().value;
        if (oldest === undefined) break;
        tickets.delete(oldest);
      }
      const ticket = randomBytes(32).toString("base64url");
      tickets.set(ticket, { ...grant, expiresAt: now() + ttlMs });
      return ticket;
    },
    /** The grant, once, for its own principal; null for unknown, expired, replayed or foreign tickets. */
    consume(ticket: string | undefined | null, ownerId: string): VoiceTicketGrant | null {
      if (!ticket || ticket.length > 256) return null;
      const grant = tickets.get(ticket);
      if (!grant) return null;
      tickets.delete(ticket);
      if (grant.expiresAt <= now() || grant.ownerId !== ownerId) return null;
      const { expiresAt: _expiresAt, ...rest } = grant;
      return rest;
    },
    sweep,
    size: () => tickets.size,
    clear: () => tickets.clear(),
  };
}
export type VoiceTicketStore = ReturnType<typeof createVoiceTicketStore>;
