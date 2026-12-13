import { useLayoutEffect, useState } from "react";
import { z } from "zod/v4";
import { useStudioAttention, type StudioAttentionSource } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { captureStudioRuntime } from "./studio-terminal-launch";

const OwnerResult = z.strictObject({ ok: z.literal(true), result: z.unknown() });

export function useDesktopStudioAttention(ownerKey: string | null, computerId: string) {
  const api = useConnection((state) => state.api);
  const [source, setSource] = useState<StudioAttentionSource | null>(null);
  useLayoutEffect(() => {
    if (!api || !ownerKey) return;
    const binding = captureStudioRuntime(computerId);
    if (!binding?.current()) return;
    const { client, current } = binding;
    const lifetime = new AbortController();
    async function read(operation: "counts" | "list", input: unknown, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!current()) throw new DOMException("Attention owner changed", "AbortError");
      const reply = await client.post<unknown>(`/api/v1/studio.attention.${operation}`, input, {
        signal, maxBytes: 512 * 1024,
      });
      signal.throwIfAborted();
      if (!current()) throw new DOMException("Attention owner changed", "AbortError");
      return OwnerResult.parse(reply).result;
    }
    setSource({
      ownerKey, signal: lifetime.signal,
      port: {
        counts: (input, { signal }) => read("counts", input, signal),
        list: (input, { signal }) => read("list", input, signal),
      },
    });
    return () => lifetime.abort();
  }, [api, computerId, ownerKey]);

  return useStudioAttention(source && source.ownerKey === ownerKey && !source.signal.aborted ? source : null);
}
