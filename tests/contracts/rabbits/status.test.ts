import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  RABBIT_STATE_PRECEDENCE, RABBIT_STATES, RabbitStatusSchema, deriveRabbitStatus, isRabbitStatusStale, rabbitAvatarDot,
  type RabbitComputerConnection, type RabbitStatusInput,
} from "../../../packages/contracts/src/rabbits/index.js";

const NOW = new Date("2026-12-08T09:00:00.000Z");
const base: RabbitStatusInput = {
  now: NOW, hatching: false, pausedUntil: null, computer: { state: "online" }, needsBlocking: false, lastTaskFailed: false, working: false,
};
const computerArb: fc.Arbitrary<RabbitComputerConnection> = fc.oneof(
  fc.constant({ state: "online" as const }), fc.constant({ state: "reconnecting" as const }), fc.constant({ state: "unknown" as const }),
  fc.record({ state: fc.constant("offline" as const), since: fc.constant("2026-12-08T08:50:00.000Z"), asleep: fc.boolean() }),
);
const inputArb = fc.record({
  now: fc.constant(NOW), hatching: fc.boolean(),
  pausedUntil: fc.constantFrom(null, "2026-12-09T09:00:00.000Z", "2026-12-07T09:00:00.000Z"),
  computer: computerArb, needsBlocking: fc.boolean(), lastTaskFailed: fc.boolean(), working: fc.boolean(),
});

describe("deriveRabbitStatus (FR-17)", () => {
  it("uses hatching > paused > offline > needs_you > error > working > idle", () => {
    expect(RABBIT_STATE_PRECEDENCE).toEqual(["hatching", "paused", "offline", "needs_you", "error", "working", "idle"]);
    expect(new Set(RABBIT_STATE_PRECEDENCE)).toEqual(new Set(RABBIT_STATES));
  });

  it.each([
    ["hatching", { hatching: true, pausedUntil: "2026-12-09T00:00:00.000Z", working: true }],
    ["paused", { pausedUntil: "2026-12-09T00:00:00.000Z", computer: { state: "offline", since: "2026-12-08T08:00:00.000Z" }, needsBlocking: true }],
    ["offline", { computer: { state: "offline", since: "2026-12-08T08:00:00.000Z" }, needsBlocking: true, working: true }],
    ["needs_you", { needsBlocking: true, lastTaskFailed: true, working: true }],
    ["error", { lastTaskFailed: true, working: true }],
    ["working", { working: true }],
    ["idle", {}],
  ] as const)("derives %s when it is the highest true condition", (state, overrides) => {
    expect(deriveRabbitStatus({ ...base, ...overrides } as RabbitStatusInput).state).toBe(state);
  });

  it("treats a pause that already ended, reconnecting and unknown computers as not blocking", () => {
    expect(deriveRabbitStatus({ ...base, pausedUntil: "2026-12-08T08:59:59.000Z" }).state).toBe("idle");
    expect(deriveRabbitStatus({ ...base, computer: { state: "reconnecting" } }).state).toBe("idle");
    expect(deriveRabbitStatus({ ...base, computer: { state: "unknown" } }).state).toBe("idle");
  });

  it("calls a sleeping free computer offline and asleep, never error", () => {
    const status = deriveRabbitStatus({ ...base, computerLabel: "Matrix free", computer: { state: "offline", since: "2026-12-08T03:00:00.000Z", asleep: true } });
    expect(status).toMatchObject({ state: "offline", asleep: true, computerLabel: "Matrix free", offlineSince: "2026-12-08T03:00:00.000Z" });
  });

  it("always yields a schema-valid status equal to the first true condition", () => {
    fc.assert(fc.property(inputArb, (input) => {
      const status = deriveRabbitStatus(input);
      expect(RabbitStatusSchema.parse(status)).toEqual(status);
      const paused = input.pausedUntil !== null && Date.parse(input.pausedUntil) > NOW.getTime();
      const truth = { hatching: input.hatching, paused, offline: input.computer.state === "offline", needs_you: input.needsBlocking,
        error: input.lastTaskFailed, working: input.working, idle: true };
      expect(status.state).toBe(RABBIT_STATE_PRECEDENCE.find((state) => truth[state]));
      expect(status.asOf).toBe(NOW.toISOString());
    }));
  });
});

describe("avatar dot and staleness", () => {
  it("maps states to the 4 derived avatar dots (done is a UI overlay)", () => {
    expect(Object.fromEntries(RABBIT_STATES.map((state) => [state, rabbitAvatarDot(state)]))).toEqual({
      hatching: "working", working: "working", needs_you: "needs_you", paused: "none", offline: "offline", idle: "none", error: "needs_you",
    });
  });

  it("marks status older than 60 s, or unreadable, as stale", () => {
    expect(isRabbitStatusStale("2026-12-08T08:59:00.000Z", NOW)).toBe(false);
    expect(isRabbitStatusStale("2026-12-08T08:58:59.999Z", NOW)).toBe(true);
    expect(isRabbitStatusStale("not a date", NOW)).toBe(true);
  });
});
