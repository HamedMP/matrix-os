import { describe, expect, it } from "vitest";
import { createLinearPeople } from "../../../../packages/platform/src/factory/linear/people.js";
import type { LinearInstallationRow } from "../../../../packages/platform/src/factory/linear/repository.js";

const INSTALLATION = { organization_id: "org-1", owner_id: "user_owner" } as unknown as LinearInstallationRow;

function people(
  userForEmail: (input: { email: string }) => Promise<{ id: string; name: string } | null>,
  listingDeadlineMs: number,
  extra: { lookupDeadlineMs?: number; accessToken?: () => Promise<string> } = {},
) {
  return createLinearPeople({
    api: { userForEmail: ({ email }) => userForEmail({ email }) },
    tokens: { accessToken: extra.accessToken ?? (async () => "tok") } as never,
    repository: { listOwnerInstallations: async () => [INSTALLATION] },
    listingDeadlineMs,
    lookupDeadlineMs: extra.lookupDeadlineMs,
    log: () => undefined,
  });
}

describe("createLinearPeople listing deadline", () => {
  // Fault detected: one slow Linear lookup held the whole linked-accounts listing past the gateway's request timeout.
  it("answers unknown for lookups still running at the shared deadline and keeps finished ones", async () => {
    const slow = people(async ({ email }) => {
      if (email === "slow@example.com") return new Promise(() => undefined);
      return { id: "lin-fast", name: "Fast" };
    }, 30);
    const started = Date.now();
    const status = await slow.statusFor("user_owner", [
      { actorId: "user_fast", email: "fast@example.com" },
      { actorId: "user_slow", email: "slow@example.com" },
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(Object.fromEntries(status)).toEqual({
      user_fast: { status: "matched", displayName: "Fast" },
      user_slow: { status: "unknown", displayName: null },
    });
  });

  // Fault detected: a lookup finishing after the deadline changed an answer already returned, or stopped filling the cache.
  it("does not change the returned answer after the deadline and caches the late result", async () => {
    let release: (() => void) | undefined;
    let lookups = 0;
    const late = people(async () => {
      lookups += 1;
      if (lookups === 1) await new Promise<void>((resolve) => { release = resolve; });
      return { id: "lin-late", name: "Late" };
    }, 20);
    const status = await late.statusFor("user_owner", [{ actorId: "user_late", email: "late@example.com" }]);
    expect(status.get("user_late")).toEqual({ status: "unknown", displayName: null });
    release!();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(status.get("user_late")).toEqual({ status: "unknown", displayName: null });
    const again = await late.statusFor("user_owner", [{ actorId: "user_late", email: "late@example.com" }]);
    expect(again.get("user_late")).toEqual({ status: "matched", displayName: "Late" });
    expect(lookups).toBe(1);
  });
});

describe("createLinearPeople manual lookup deadline", () => {
  // Fault detected: a token refresh plus a user query (each with its own 10 s timeout) ran past the gateway's
  // 10 s budget for the whole manual link, so the gateway gave up while the platform was still waiting.
  it("answers unavailable at its own deadline even when the refresh and the query are each slow but succeed", async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const slow = people(async () => { await wait(40); return { id: "lin-1", name: "Ada" }; }, 1000, {
      lookupDeadlineMs: 50,
      accessToken: async () => { await wait(40); return "tok"; },
    });
    const started = Date.now();
    expect(await slow.lookup("user_owner", "ada@example.com")).toEqual({ kind: "unavailable" });
    expect(Date.now() - started).toBeLessThan(80);
    // The late answer still fills the cache, so the owner's retry answers at once.
    await wait(60);
    expect((await slow.statusFor("user_owner", [{ actorId: "user_ada", email: "ada@example.com" }])).get("user_ada"))
      .toEqual({ status: "matched", displayName: "Ada" });
  });

  // Fault detected: the owner's retry of a manual link ignored the late result already cached and timed out again.
  it("answers the owner's retry from the late result the timed-out lookup cached", async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let queries = 0;
    const slow = people(async () => {
      queries += 1;
      await wait(queries === 1 ? 40 : 1000);
      return { id: "lin-1", name: "Ada" };
    }, 1000, { lookupDeadlineMs: 20 });
    expect(await slow.lookup("user_owner", "ada@example.com")).toEqual({ kind: "unavailable" });
    await wait(40);
    expect(await slow.lookup("user_owner", "Ada@example.com")).toEqual({
      kind: "found", organizationId: "org-1", linearUserId: "lin-1", displayName: "Ada",
    });
    expect(queries).toBe(1);
  });

  it("keeps the default manual lookup budget under the gateway's 10 s request timeout", async () => {
    const { LINEAR_PEOPLE_LOOKUP_DEADLINE_MS } = await import("../../../../packages/platform/src/factory/linear/people.js");
    expect(LINEAR_PEOPLE_LOOKUP_DEADLINE_MS).toBeLessThan(10_000);
  });
});
