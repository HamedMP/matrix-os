import { useCallback, useEffect, useState } from "react";
import { memorySourceLine, type MemoryItem } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import type { MemoryClient } from "./memory-client.js";
import { MEMORY_COPY } from "./memory-copy.js";

function requestId(): string { return `req_mem_${globalThis.crypto.randomUUID().replaceAll("-", "")}`; }

/**
 * Suggestions (R15): facts Matrix inferred but the owner never said. Nothing here is used until the owner keeps it;
 * Dismiss forgets it (Matrix may suggest it again later). Hidden when there are none, never "all caught up".
 */
export function MemorySuggestions({ client, count, onChanged }: { client: MemoryClient; count: number; onChanged(): void }) {
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (count === 0) { setItems([]); return; }
    let current = true;
    client.list({ state: "suggested", limit: 50 }).then((page) => {
      if (!current) return;
      setItems(page.items);
      setLoadFailed(false);
      setError(null);
    }).catch((cause: unknown) => {
      console.warn("[memory] Suggestions failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (current) { setLoadFailed(true); setError(MEMORY_COPY.loadFailed); }
    });
    return () => { current = false; };
  }, [client, count, reload]);
  const act = useCallback(async (item: MemoryItem, keep: boolean) => {
    setPending(item.id);
    setError(null);
    try {
      if (keep) await client.confirm(item.id, item.revision);
      else await client.forget(item.id, { baseRevision: item.revision, suppress: false, clientRequestId: requestId() });
      setItems((current) => current?.filter((row) => row.id !== item.id) ?? null);
      onChanged();
    } catch (cause: unknown) {
      console.warn("[memory] Suggestion action failed:", cause instanceof Error ? cause.name : "UnknownError");
      setError(MEMORY_COPY.saveFailed);
    } finally {
      setPending(null);
    }
  }, [client, onChanged]);
  if (count === 0 || (items !== null && items.length === 0 && !error)) return null;
  return (
    <section aria-labelledby="memory-suggestions-title" className="mx-4 mb-2 rounded-lg border p-3" style={{ borderColor: "var(--border-default)" }}
      data-testid="memory-suggestions">
      <h2 id="memory-suggestions-title" className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
        Matrix wants to remember · {items?.length ?? count}
      </h2>
      <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>Nothing here is used until you keep it.</p>
      {error ? (
        <p role="alert" className="mt-2 flex items-center gap-2 text-xs" style={{ color: "var(--studio-tint-text-failed, var(--danger-text, var(--destructive-text, var(--text-primary))))" }}>
          {error}
          {loadFailed ? <button type="button" className="underline" onClick={() => setReload((value) => value + 1)}>Retry</button> : null}
        </p>
      ) : null}
      <ul className="mt-2 flex flex-col gap-2">
        {(items ?? []).map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm" style={{ color: "var(--text-primary)" }}>{item.content}</p>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>{memorySourceLine(item)}</p>
            </div>
            <Button disabled={pending === item.id} onClick={() => void act(item, true)}>Keep</Button>
            <Button variant="secondary" disabled={pending === item.id} onClick={() => void act(item, false)}>Dismiss</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
