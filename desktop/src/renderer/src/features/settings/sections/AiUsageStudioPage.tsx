import { useCallback, useEffect, useMemo } from "react";
import { AiUsagePage, BudgetsPanel } from "@matrix-os/ui/settings";
import { ChatUsagePanel } from "@matrix-os/ui";
import { createDesktopChatUsageClient } from "../chat-usage-transport";
import { desktopProviderIdentityKey } from "../../../lib/provider-settings-identity";
import { createDesktopBudgetsClient } from "../budgets-client";
import { loadDesktopUsage } from "../../../lib/ai-usage-history";
import { invoke } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import { useRuntimeComputers } from "../../../stores/runtime-computers";

/**
 * Electron Desktop · AI usage (spec 2792 LC-16, Figma 3g.2) on the shared
 * page. Reads the selected computer, after syncing this computer's usage into it
 * (the same flow as today's page), so runs made on the Mac are counted once.
 * Other computers join once a per-computer credential path exists.
 */
export default function AiUsageStudioPage() {
  const api = useConnection((state) => state.api);
  const owner = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const identityKey = useConnection(desktopProviderIdentityKey);
  const chatUsage = useMemo(() => api && owner ? createDesktopChatUsageClient(api.forRuntime(runtimeSlot),
    () => api === useConnection.getState().api && desktopProviderIdentityKey(useConnection.getState()) === identityKey) : null,
    [api, owner, identityKey, runtimeSlot]);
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
  const load = useCallback(async (_computer: { id: string }, signal: AbortSignal) => {
    if (!api) throw new Error("Usage unavailable");
    return (await loadDesktopUsage({
      sync: () => invoke("runtime:ai-usage-sync", { runtimeSlot, authGeneration, force: false }),
      api: api.forRuntime(runtimeSlot),
      owner,
      signal,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })).snapshot;
  }, [api, owner, runtimeSlot, authGeneration]);
  const budgets = useMemo(() => (api ? createDesktopBudgetsClient(api) : null), [api]);
  return (
    <div className="px-5 py-4">
      <AiUsagePage computers={computers} load={load} limits={budgets ? <BudgetsPanel client={budgets} /> : null}>
        {chatUsage && <ChatUsagePanel key={identityKey} client={chatUsage} identityKey={identityKey} />}
      </AiUsagePage>
    </div>
  );
}
