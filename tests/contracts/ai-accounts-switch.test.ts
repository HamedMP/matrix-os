import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { POOL_ACCOUNT_KINDS, decideSwitch, type AccountPool } from "@matrix-os/contracts/ai-accounts";

// Spec 2792 LC-19 / open question 27b. Faults caught: switching onto a
// personal subscription, onto the account that just hit its limit, onto a
// disabled or unavailable member, or switching when the policy says ask.
const memberArb = fc.record({ kind: fc.constantFrom(...POOL_ACCOUNT_KINDS), enabled: fc.boolean() });
const poolArb = fc.record({
  members: fc.array(memberArb, { maxLength: 8 }),
  onLimit: fc.constantFrom("ask", "switch", "handoff" as const),
}).map(({ members, onLimit }): AccountPool => ({
  harness: "claude", onLimit: onLimit as AccountPool["onLimit"], autoContinue: false, revision: 1,
  members: members.map((member, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, harness: "claude", accountRef: `a${index}`, label: `a${index}`,
    provider: "anthropic", kind: member.kind, position: index, enabled: member.enabled, autoSwitchTarget: member.kind !== "personal_subscription",
  })),
}));

describe("decideSwitch", () => {
  it("only ever switches to an enabled, available, non-personal member other than the current one", () => {
    fc.assert(fc.property(poolArb, fc.nat(9), fc.boolean(), fc.array(fc.nat(7)), (pool, currentIndex, auto, unavailableIdx) => {
      const current = pool.members[currentIndex]?.id ?? null;
      const unavailable = new Set(unavailableIdx.map((index) => pool.members[index]?.id).filter((id): id is string => Boolean(id)));
      const decision = decideSwitch({ pool, signal: { memberId: current }, autoSwitchEnabled: auto, unavailable });
      if (pool.onLimit !== "switch") expect(decision.outcome).toBe(pool.onLimit === "ask" ? "asked" : "handoff");
      if (pool.onLimit === "switch" && !auto) expect(decision.outcome).toBe("asked");
      if (decision.outcome === "switched") {
        expect(decision.to.kind).not.toBe("personal_subscription");
        expect(decision.to.enabled).toBe(true);
        expect(decision.to.id).not.toBe(current);
        expect(unavailable.has(decision.to.id)).toBe(false);
      }
      if (decision.outcome === "exhausted") {
        expect(pool.members.some((member) => member.enabled && member.kind !== "personal_subscription" && member.id !== current && !unavailable.has(member.id))).toBe(false);
      }
    }));
  });

  it("takes the next member after the current one, then wraps", () => {
    const pool = fc.sample(poolArb, 1)[0]!;
    const members = ["api_key", "team_seat", "api_key"].map((kind, index) => ({ ...pool.members[0] ?? {}, id: `00000000-0000-4000-8000-00000000000${index}`, accountRef: `k${index}`, label: `k${index}`, provider: "anthropic", harness: "claude" as const, kind: kind as "api_key", position: index, enabled: true, autoSwitchTarget: true }));
    const switching: AccountPool = { ...pool, onLimit: "switch", askBeforePayAsYouGo: false, members };
    expect(decideSwitch({ pool: switching, signal: { memberId: members[1]!.id }, autoSwitchEnabled: true })).toMatchObject({ to: { accountRef: "k2" } });
    expect(decideSwitch({ pool: switching, signal: { memberId: members[2]!.id }, autoSwitchEnabled: true })).toMatchObject({ to: { accountRef: "k0" } });
    expect(decideSwitch({ pool: { ...switching, askBeforePayAsYouGo: true }, signal: { memberId: members[1]!.id }, autoSwitchEnabled: true })).toEqual({ outcome: "asked", to: null });
  });
});
