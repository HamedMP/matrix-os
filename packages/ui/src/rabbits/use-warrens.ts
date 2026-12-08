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
  /** Creates a warren; on failure returns safe copy for the form, which keeps the name for a retry. */
  const create = useCallback(async (name: string): Promise<{ ok: true; warrenId: string } | { ok: false; error: string }> => {
    if (!client) return { ok: false, error: "Warrens aren't available here." };
    try {
      const warren = await client.warrens.create({ clientRequestId: `req_${randomUUID()}`, name });
      refresh();
      return { ok: true, warrenId: warren.warrenId };
    } catch (error: unknown) {
      const code = error instanceof RabbitsClientError ? error.code : "UnknownError";
      console.warn("[rabbits] warren create failed", code);
      return { ok: false, error: code === "capacity" ? "You have 32 warrens. Remove one to add another." : "That warren didn't save. Try again." };
    }
  }, [client, refresh]);
  return { list, refresh, create };
}
