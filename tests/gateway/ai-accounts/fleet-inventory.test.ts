import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { expect, it, vi } from "vitest";
import type { ProviderAccessSource, ProviderAccount } from "@matrix-os/contracts";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { bindFleetAccounts } from "../../../packages/gateway/src/ai-accounts/fleet-inventory.js";
import { readFleetAccountInventory } from "../../../packages/gateway/src/agents/mission/fleet-accounts.js";

it("returns the owner's real pool members, keeps unknown counts, and joins only matching unexpired windows", async () => {
  const { dialect } = await KyselyPGlite.create();
  const db = new Kysely<any>({ dialect });
  const repository = new AccountPoolRepository(db);
  const at = new Date();
  const reset = new Date(+at + 3600000).toISOString();
  const account: ProviderAccount = { id: "native-codex", providerId: "openai", accessSourceId: "local-profile",
    displayName: "Codex", authMethod: "terminal", authState: "authenticated", lastCheckedAt: at.toISOString(),
    dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 } };
  const source: ProviderAccessSource = { id: account.accessSourceId, kind: "provider_account", providerId: "openai",
    accountId: account.id, displayName: "Codex", fundingKind: "owner_subscription", eligibleModelIds: [],
    readiness: { state: "ready", action: "none", safeReason: null, checkedAt: at.toISOString(), staleAfter: reset },
    usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account",
      asOf: at.toISOString(), usedBasisPoints: 9700, resetsAt: reset, windows: [
        { id: "five_hour", label: "5h", usedBasisPoints: 9700, resetsAt: reset },
        { id: "seven_day", label: "Week", usedBasisPoints: 500, resetsAt: at.toISOString() },
      ] } };
  const snapshot = vi.fn(async () => ({ accounts: [account], accessSources: [source] }));
  const read = bindFleetAccounts("owner", "primary", db, { getSnapshot: snapshot }, async () => true);
  const signal = new AbortController().signal;
  try {
    await repository.bootstrap();
    expect(await read("owner", signal)).toEqual([]);
    expect(snapshot).not.toHaveBeenCalled();
    const pool = await repository.update({ harness: "codex", onLimit: "ask", autoContinue: false, baseRevision: 0,
      members: [{ accountRef: account.id, label: "Personal", provider: "openai", kind: "personal_subscription", enabled: true },
        { accountRef: "matrix-ai-credit", label: "Matrix AI credit", provider: "matrix", kind: "matrix_credit", enabled: true }] });
    expect(await read("another-owner", signal)).toBeNull();
    expect(await bindFleetAccounts("owner", "owned-other", db, { getSnapshot: snapshot }, async () => true)("owner", signal)).toBeNull();
    expect(snapshot).not.toHaveBeenCalled();
    const rows = await readFleetAccountInventory(read, "owner", signal);
    expect(rows).toMatchObject([
      { accountId: pool.members[0]!.id, label: "Personal", fiveHourPct: 97, resetsAt: reset, weeklyPct: null,
        weeklyResetsAt: null, level: "critical", agentCount: null, stale: false },
      { accountId: pool.members[1]!.id, label: "Matrix AI credit", fiveHourPct: null, weeklyPct: null, agentCount: null },
    ]);
    if (source.usage.kind !== "subscription_allowance") throw new Error("Expected allowance fixture");
    source.usage.asOf = new Date(+at - 11 * 60_000).toISOString();
    expect((await read("owner", signal))?.[0]).toMatchObject({ fiveHourPct: 97, stale: true, observedAt: source.usage.asOf });
    account.accessSourceId = "replaced";
    expect((await read("owner", signal))?.[0]).toMatchObject({ fiveHourPct: null, stale: true });
    snapshot.mockRejectedValueOnce(new Error("reader unavailable"));
    expect((await read("owner", signal))?.[0]).toMatchObject({ label: "Personal", fiveHourPct: null, stale: true });
  } finally { await db.destroy(); }
});
