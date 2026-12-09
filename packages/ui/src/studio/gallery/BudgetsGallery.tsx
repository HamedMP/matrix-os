import { useMemo } from "react";
import { BudgetsSchema, reachedThresholds, type Budgets } from "@matrix-os/contracts/ai-accounts";
import { BudgetsPanel } from "../../ai-usage/BudgetsPanel.js";
import { BudgetConflictError, type BudgetsClient } from "../../ai-usage/budgets-client.js";

const dollars = (amount: number) => amount * 1_000_000;
const caps = [
  ["owner", "owner", "All usage", 2422, 3000],
  ["project", "matrix-os", "matrix-os", 1840, 2000],
  ["project", "kiki", "kiki", 410, 600],
  ["agent", "ci-medic", "CI Medic (agent)", 96, 150],
] as const;

function fixtureClient(): BudgetsClient {
  let snapshot: Budgets = BudgetsSchema.parse({
    period: "2026-12", revision: 1, observedAt: "2026-12-19T12:00:00Z",
    spentMicroUsd: dollars(2422), forecastMicroUsd: dollars(2890),
    daily: [121, 370, 718, 945, 1390, 1595, 2020, 2210, 2422].map((amount, index) => ({
      day: `2026-12-${String(1 + index * 2).padStart(2, "0")}`, cumulativeMicroUsd: dollars(amount),
    })),
    budgets: caps.map(([scope, scopeId, label, spent, cap]) => ({
      scope, scopeId, label, spentMicroUsd: dollars(spent), capMicroUsd: dollars(cap),
      onCap: "switch", reached: spent >= 0.8 * cap ? [80] : [],
    })),
  });
  return {
    async get() { return snapshot; },
    async update(update) {
      if (snapshot.revision !== update.baseRevision) throw new BudgetConflictError();
      snapshot = {
        ...snapshot, revision: snapshot.revision + 1,
        budgets: update.budgets.map(budget => {
          const prior = snapshot.budgets.find(item => item.scope === budget.scope && item.scopeId === budget.scopeId);
          const spentMicroUsd = budget.scope === "owner" ? snapshot.spentMicroUsd : prior?.spentMicroUsd ?? null;
          return { ...budget, spentMicroUsd, reached: reachedThresholds(spentMicroUsd, budget.capMicroUsd) };
        }),
      };
      return snapshot;
    },
  };
}

/** Populated 11.3 fixture; writes live only for this gallery mount. */
export function BudgetsGallery() {
  const client = useMemo(fixtureClient, []);
  return <section aria-label="11.3 Budgets and forecast"><BudgetsPanel client={client} /></section>;
}
