import { useCallback, useEffect, useMemo } from "react";
import { AiUsagePage, BudgetsPanel } from "@matrix-os/ui/settings";
import { createDesktopBudgetsClient } from "../budgets-client";
import { loadMatrixUsage } from "../../../lib/ai-usage-history";
import { useConnection } from "../../../stores/connection";
import { useRuntimeComputers } from "../../../stores/runtime-computers";

/**
 * Electron Desktop · AI usage (spec 2792 LC-16, Figma 3g.2) on the shared
 * page. Reads the selected computer; other computers join once a
 * per-computer credential path exists. The Mac sync stays on the old page.
 */
export default function AiUsageStudioPage() {
  const api = useConnection((state) => state.api);
  const owner = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const listed = useRuntimeComputers((state) => state.computers);
  const refresh = useRuntimeComputers((state) => state.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  // swarm-stub: computers.list from WS-2. The renderer's token is bound to the selected
  // computer, so other computers' usage needs a per-computer credential first; until then
  // only the selected computer is read (never its numbers under another computer's name).
  const computers = useMemo(() => {
    const selected = listed.find((computer) => computer.runtimeSlot === runtimeSlot);
    return [{ id: runtimeSlot, label: selected?.label ?? "This computer" }];
  }, [listed, runtimeSlot]);
  const load = useCallback(async (computer: { id: string }, signal: AbortSignal) => {
    if (!api) throw new Error("Usage unavailable");
    return (await loadMatrixUsage(api, owner, signal, {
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
