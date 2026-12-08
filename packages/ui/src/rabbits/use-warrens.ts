import { useCallback, useEffect, useState } from "react";
import type { WarrenSummary } from "@matrix-os/contracts/rabbits";
import { randomUUID } from "../random-uuid.js";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

/** Warrens on the record computer, for the sidebar (R.1 "Warrens"). */
export function useWarrens(client: RabbitsClient | undefined) {
  const [list, setList] = useState<WarrenSummary[]>([]);
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    client.warrens.list().then(
      (warrens) => { if (!cancelled) setList(warrens); },
      (error: unknown) => console.warn("[rabbits] warrens unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError"),
    );
    return () => { cancelled = true; };
  }, [client, generation]);
  const create = useCallback(async (name: string): Promise<string | null> => {
    if (!client) return null;
    try {
      const warren = await client.warrens.create({ clientRequestId: `req_${randomUUID()}`, name });
      refresh();
      return warren.warrenId;
    } catch (error: unknown) {
      console.warn("[rabbits] warren create failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
      return null;
    }
  }, [client, refresh]);
  return { list, refresh, create };
}
