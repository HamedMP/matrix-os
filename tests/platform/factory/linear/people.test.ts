import { describe, expect, it } from "vitest";
import { createLinearPeople } from "../../../../packages/platform/src/factory/linear/people.js";
import type { LinearInstallationRow } from "../../../../packages/platform/src/factory/linear/repository.js";

const INSTALLATION = { organization_id: "org-1", owner_id: "user_owner" } as unknown as LinearInstallationRow;

function people(userForEmail: (input: { email: string }) => Promise<{ id: string; name: string } | null>, listingDeadlineMs: number) {
  return createLinearPeople({
    api: { userForEmail: ({ email }) => userForEmail({ email }) },
    tokens: { accessToken: async () => "tok" } as never,
    repository: { listOwnerInstallations: async () => [INSTALLATION] },
    listingDeadlineMs,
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
