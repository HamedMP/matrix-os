import { BudgetsSchema, type Budgets, type BudgetsUpdate } from "@matrix-os/contracts/ai-accounts";

/** swarm-stub: @matrix-os/client `budgets.get|update` from WS-2 (requests/ws15-ops-lifecycle.md). */
export class BudgetConflictError extends Error {
  constructor() { super("revision_conflict"); this.name = "BudgetConflictError"; }
}
export interface BudgetsClient {
  get(signal?: AbortSignal): Promise<Budgets>;
  update(update: BudgetsUpdate): Promise<Budgets>;
}

export function createBudgetsClient(fetcher: (path: string, init: RequestInit) => Promise<Response>, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): BudgetsClient {
  const path = `/api/ai/budgets?timeZone=${encodeURIComponent(timeZone)}`;
  const read = async (res: Response) => {
    if (res.status === 409) throw new BudgetConflictError();
    if (!res.ok) throw new Error(`budgets_unavailable_${res.status}`);
    return BudgetsSchema.parse(await res.json());
  };
  return {
    async get(signal) {
      return read(await fetcher(path, { signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15_000)]) }));
    },
    async update(update) {
      return read(await fetcher(path, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(update), signal: AbortSignal.timeout(15_000),
      }));
    },
  };
}
