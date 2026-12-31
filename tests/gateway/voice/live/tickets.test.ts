import { describe, expect, it } from "vitest";
import { createVoiceTicketStore } from "../../../../packages/gateway/src/voice/live/tickets.js";
import { createOwnerRateLimiter } from "../../../../packages/gateway/src/voice/live/limits.js";

const REQUEST = { mode: "talk" as const, turnMode: "hands_free" as const, surface: "web_desktop" as const };

describe("voice session tickets", () => {
  it("is single-use and bound to its principal", () => {
    const store = createVoiceTicketStore();
    const ticket = store.issue({ ownerId: "owner", sessionId: "vs_a", epoch: 1, request: REQUEST });
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.consume(ticket, "owner")).toMatchObject({ sessionId: "vs_a", epoch: 1 });
    expect(store.consume(ticket, "owner")).toBeNull();
  });

  it("refuses a foreign principal and burns the ticket", () => {
    const store = createVoiceTicketStore();
    const ticket = store.issue({ ownerId: "owner", sessionId: "vs_a", epoch: 1, request: REQUEST });
    expect(store.consume(ticket, "someone-else")).toBeNull();
    expect(store.consume(ticket, "owner")).toBeNull();
  });

  it("expires after 60 s and caps the map at 64", () => {
    let at = 0;
    const store = createVoiceTicketStore({ now: () => at });
    const ticket = store.issue({ ownerId: "owner", sessionId: "vs_a", epoch: 1, request: REQUEST });
    at = 60_000;
    expect(store.consume(ticket, "owner")).toBeNull();
    for (let index = 0; index < 70; index += 1) store.issue({ ownerId: "owner", sessionId: `vs_${index}`, epoch: 1, request: REQUEST });
    expect(store.size()).toBe(64);
    expect(store.consume(undefined, "owner")).toBeNull();
    expect(store.consume("x".repeat(300), "owner")).toBeNull();
  });
});

describe("session create rate limit", () => {
  it("allows 10 a minute per owner and keeps at most 256 owners", () => {
    let at = 0;
    const limiter = createOwnerRateLimiter({ now: () => at });
    const results = Array.from({ length: 11 }, () => limiter.take("owner"));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(results[10]).toBe(false);
    at = 60_000;
    expect(limiter.take("owner")).toBe(true);
    for (let index = 0; index < 300; index += 1) limiter.take(`o${index}`);
    expect(limiter.size()).toBe(256);
  });
});
