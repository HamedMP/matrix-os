import { BudgetsSchema } from "@matrix-os/contracts/ai-accounts";
import { BudgetConflictError, type BudgetsClient } from "@matrix-os/ui/settings";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";

/** Electron Desktop transport for budgets (swarm-stub for WS-2 `budgets.*`). */
export function createDesktopBudgetsClient(api: ApiClient): BudgetsClient {
  const path = `/api/ai/budgets?timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`;
  const options = { timeoutMs: 15_000, cache: "no-store" as const };
  return {
    async get(signal) {
      return BudgetsSchema.parse(await api.get(path, { ...options, ...(signal ? { signal } : {}) }));
    },
    async update(update) {
      try {
        return BudgetsSchema.parse(await api.put(path, update, options));
      } catch (error: unknown) {
        if (error instanceof AppError && error.httpStatus === 409) throw new BudgetConflictError();
        throw error;
      }
    },
  };
}
