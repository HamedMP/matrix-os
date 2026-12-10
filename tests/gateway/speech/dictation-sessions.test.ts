import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { CreateDictationSessionResponseSchema } from "@matrix-os/contracts/speech-live";
import { createDictationSessions } from "../../../packages/gateway/src/speech/dictation-sessions.js";

describe("gateway dictation sessions", () => {
  it("redeems a valid ticket once for its owner and binds the authorized chat", () => {
    const sessions = createDictationSessions();
    const request = { chatId: "chat-1", locale: "en-US" };
    const ticket = CreateDictationSessionResponseSchema.parse(sessions.issue("owner", request)).ticket;
    const altered = ticket.slice(0, -1) + (ticket.endsWith("A") ? "B" : "A");
    expect(sessions.claim("owner", altered)).toEqual({ ok: false, code: "invalid_ticket" });
    expect(sessions.claim("someone-else", ticket)).toEqual({ ok: false, code: "invalid_ticket" });
    const claim = sessions.claim("owner", ticket);
    expect(claim).toMatchObject({ ok: true, request, epoch: 1 });
    expect(sessions.claim("owner", ticket)).toEqual({ ok: false, code: "invalid_ticket" });
    sessions.close();
  });

  it("enforces two active sessions per owner and four per gateway", () => {
    const sessions = createDictationSessions();
    const claim = (owner: string) => {
      const { ticket } = CreateDictationSessionResponseSchema.parse(sessions.issue(owner, {}));
      return sessions.claim(owner, ticket);
    };
    const first = claim("a");
    expect(first.ok).toBe(true);
    expect(claim("a").ok).toBe(true);
    expect(claim("a")).toEqual({ ok: false, code: "session_limit_reached" });
    expect(claim("b").ok).toBe(true);
    expect(claim("b").ok).toBe(true);
    expect(claim("c")).toEqual({ ok: false, code: "session_limit_reached" });
    if (!first.ok) throw new Error("First claim failed");
    first.release();
    expect(claim("c").ok).toBe(true);
    first.release();
    expect(claim("d")).toEqual({ ok: false, code: "session_limit_reached" });
    sessions.close();
  });

  it("expires unclaimed tickets and evicts the oldest when issuance is full", () => {
    let now = 0;
    const sessions = createDictationSessions({ now: () => now });
    const first = CreateDictationSessionResponseSchema.parse(sessions.issue("owner", {})).ticket;
    now = 60_000;
    expect(sessions.claim("owner", first)).toEqual({ ok: false, code: "invalid_ticket" });
    const issued = Array.from({ length: 65 }, () => CreateDictationSessionResponseSchema.parse(sessions.issue("owner", {})).ticket);
    expect(sessions.claim("owner", issued[0])).toEqual({ ok: false, code: "invalid_ticket" });
    expect(sessions.claim("owner", issued[64]).ok).toBe(true);
    sessions.close();
  });

  it("stops admission and informs all outstanding claims during shutdown", () => {
    const sessions = createDictationSessions();
    const first = CreateDictationSessionResponseSchema.parse(sessions.issue("owner", {})).ticket;
    const pending = CreateDictationSessionResponseSchema.parse(sessions.issue("owner", {})).ticket;
    const active = sessions.claim("owner", first);
    if (!active.ok) throw new Error("First claim failed");
    sessions.close();
    expect(active.signal.aborted).toBe(true);
    expect(active.signal.reason).toBe("server_shutdown");
    expect(sessions.issue("owner", {})).toBeNull();
    expect(sessions.claim("owner", pending)).toEqual({ ok: false, code: "unavailable" });
  });

  it("reclaims an abandoned socket's active slot at the maximum session duration", () => {
    vi.useFakeTimers();
    const sessions = createDictationSessions();
    try {
      const claim = () => {
        const { ticket } = CreateDictationSessionResponseSchema.parse(sessions.issue("owner", {}));
        return sessions.claim("owner", ticket);
      };
      const first = claim();
      if (!first.ok) throw new Error("First claim failed");
      expect(claim().ok).toBe(true);
      vi.advanceTimersByTime(30 * 60_000);
      expect(first.signal.reason).toBe("max_duration");
      expect(claim()).toMatchObject({ ok: true, epoch: 3 });
    } finally {
      sessions.close();
      vi.useRealTimers();
    }
  });

  it("agrees with the admission model across ticket, claim, release and shutdown interleavings", () => {
    const owner = fc.constantFrom("alice", "bob", "cara");
    const command = fc.record({
      kind: fc.constantFrom("claim", "claim", "present", "expire", "release"),
      slot: fc.integer({ min: 0, max: 4 }),
      requester: owner,
    });
    fc.assert(fc.property(fc.array(owner, { minLength: 5, maxLength: 5 }), fc.array(command, { minLength: 5, maxLength: 40 }), (owners, commands) => {
      let now = 0;
      const sessions = createDictationSessions({ now: () => now });
      const expected = owners.map((issuedTo) => ({ issuedTo, consumed: false, active: false }));
      const tickets = owners.map((issuedTo) => CreateDictationSessionResponseSchema.parse(sessions.issue(issuedTo, {})).ticket);
      const live = new Map<number, Extract<ReturnType<typeof sessions.claim>, { ok: true }>>();
      try {
        for (const { kind, slot, requester } of commands) {
          const entry = expected[slot];
          if (kind === "expire") {
            now = 60_000;
            continue;
          }
          if (kind === "release") {
            live.get(slot)?.release();
            entry.active = false;
            continue;
          }
          const actor = kind === "claim" ? entry.issuedTo : requester;
          const actual = sessions.claim(actor, tickets[slot]);
          if (entry.consumed || now >= 60_000 || entry.issuedTo !== actor) {
            expect(actual).toEqual({ ok: false, code: "invalid_ticket" });
            continue;
          }

          entry.consumed = true;
          const active = expected.filter((item) => item.active);
          if (active.length >= 4 || active.filter((item) => item.issuedTo === actor).length >= 2) {
            expect(actual).toEqual({ ok: false, code: "session_limit_reached" });
          } else {
            expect(actual.ok).toBe(true);
            if (!actual.ok) throw new Error("Expected a lease");
            entry.active = true;
            live.set(slot, actual);
          }
        }

        sessions.close();
        expected.forEach((entry, slot) => {
          if (entry.active) expect(live.get(slot)?.signal.reason).toBe("server_shutdown");
          expect(sessions.claim(entry.issuedTo, tickets[slot])).toEqual({ ok: false, code: "unavailable" });
        });
      } finally {
        sessions.close();
      }
    }));
  });
});
