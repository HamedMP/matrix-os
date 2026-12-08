import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { AiUsagePage } from "@matrix-os/ui/settings";
import { loadMatrixUsage } from "../../../lib/ai-usage-history";
import type { ApiClient } from "../../../lib/api";
import { invoke, onEvent } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import { useRuntimeComputers } from "../../../stores/runtime-computers";
import type { AiUsageSyncedEvent } from "../../../../../shared/ai-usage-ipc";

/**
 * Electron Desktop · AI usage (spec 2792 LC-16, Figma 3g.2) on the shared
 * page. Reads the selected computer while syncing this Mac's usage, then
 * reads the combined export when the transfer finishes.
 * Other computers join once a per-computer credential path exists.
 */
export default function AiUsageStudioPage() {
  const api = useConnection((state) => state.api);
  const owner = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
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
  return <RuntimeUsage key={JSON.stringify([owner, runtimeSlot, authGeneration])}
    api={api} owner={owner} runtimeSlot={runtimeSlot} authGeneration={authGeneration} computers={computers} />;
}

const syncLabels = {
  syncing: "Syncing usage from this Mac…",
  synced: "Usage synced from this Mac.",
  failed: "Mac usage sync failed. It will retry automatically.",
  unpaired: "Mac usage sync is not set up.",
};

function RuntimeUsage({ api, owner, runtimeSlot, authGeneration, computers }: {
  api: ApiClient | null;
  owner: string | null;
  runtimeSlot: string;
  authGeneration: number;
  computers: readonly { id: string; label: string }[];
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    attempt: number;
    status: "synced" | "unpaired" | "failed";
    syncedAt: string | null;
  } | null>(null);

  const handleSynced = useEffectEvent((event: AiUsageSyncedEvent) => {
    if (event.ownerId !== owner || event.runtimeSlot !== runtimeSlot || event.authGeneration !== authGeneration) return;
    setResult({ attempt, status: "synced", syncedAt: event.syncedAt });
  });

  useEffect(() => onEvent("runtime:ai-usage-synced", (event) => handleSynced(event)), []);

  useEffect(() => {
    if (!api || !owner) return;
    let active = true;
    invoke("runtime:ai-usage-sync", { runtimeSlot, authGeneration, force: attempt > 0 })
      .then((response) => {
        if (active) setResult({
          attempt, status: response.status, syncedAt: response.status === "synced" ? response.syncedAt : null,
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.warn("[ai-usage] Mac sync failed", error instanceof Error ? error.name : "UnknownError");
        setResult((previous) => ({ attempt, status: "failed", syncedAt: previous?.syncedAt ?? null }));
      });
    return () => { active = false; };
  }, [api, owner, runtimeSlot, authGeneration, attempt]);

  const syncedAt = result?.syncedAt;
  const load = useCallback(async (_computer: { id: string }, signal: AbortSignal) => {
    if (!api) throw new Error("Usage unavailable");
    return (await loadMatrixUsage(api.forRuntime(runtimeSlot), owner, signal, {
      syncedExport: Boolean(syncedAt),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })).snapshot;
  }, [api, owner, runtimeSlot, syncedAt]);
  const loadLocal = useCallback(async (_computer: { id: string }, signal: AbortSignal) => {
    signal.throwIfAborted();
    const snapshot = await invoke("runtime:ai-usage", { runtimeSlot, authGeneration });
    signal.throwIfAborted();
    return snapshot;
  }, [runtimeSlot, authGeneration]);
  const status = result?.attempt === attempt ? result.status : "syncing";
  return (
    <>
      {api && owner ? <p className="mx-usage-sub" role="status">{syncLabels[status]}</p> : null}
      <AiUsagePage computers={computers} load={load} loadLocal={owner ? loadLocal : undefined} onRefresh={() => setAttempt((value) => value + 1)} />
    </>
  );
}
