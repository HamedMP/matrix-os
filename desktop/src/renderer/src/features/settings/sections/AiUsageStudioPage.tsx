import { useCallback, useEffect, useMemo } from "react";
import { AiUsagePage, BudgetsPanel } from "@matrix-os/ui/settings";
import { createDesktopBudgetsClient } from "../budgets-client";
import { loadMatrixUsage } from "../../../lib/ai-usage-history";
import { useConnection } from "../../../stores/connection";
import { useRuntimeComputers } from "../../../stores/runtime-computers";

/**
 * Electron Desktop · AI usage across every computer this account can open
 * (spec 2792 LC-16, Figma 3g.2). Each computer is read once per range from
 * its own gateway; the Mac sync stays on the per-computer page.
 */
export default function AiUsageStudioPage() {
  const api = useConnection((state) => state.api);
  const owner = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const listed = useRuntimeComputers((state) => state.computers);
  const refresh = useRuntimeComputers((state) => state.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  const computers = useMemo(
    () => (listed.length
      ? listed.map((computer) => ({ id: computer.runtimeSlot, label: computer.label }))
      : [{ id: runtimeSlot, label: "This computer" }]),
    [listed, runtimeSlot],
  );
  const load = useCallback(async (computer: { id: string }, signal: AbortSignal) => {
    if (!api) throw new Error("Usage unavailable");
    return (await loadMatrixUsage(api.forRuntime(computer.id), owner, signal, {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })).snapshot;
  }, [api, owner]);
  const budgets = useMemo(() => (api ? createDesktopBudgetsClient(api) : null), [api]);
  return (
    <div className="px-5 py-4">
      <AiUsagePage computers={computers} load={load} />
      {budgets ? <BudgetsPanel client={budgets} /> : null}
    </div>
  );
}
