"use client";

/**
 * Choosing a starter space on the empty board (spec 2797 → Decisions → Empty
 * first board): one tap asks the gateway to copy the starter into the owner's
 * space (`POST /api/blackboard/starters/:id`), then reloads the space so the
 * board opens its new home. One request at a time, one mutation id per tap,
 * a timeout, and a fixed message on failure.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import { logFailure } from "../compose/messages";
import type { StarterSpaceId } from "./types";
import { spaceKey } from "./useBoard";
import { gatewayHref } from "./gateway-href";

const TIMEOUT_MS = 15_000;
export const STARTER_FAILED = "Matrix could not set up that space. Try again in a moment.";

export interface StarterControl {
  choose(id: StarterSpaceId): void;
  busy: boolean;
  notice: string | null;
}

export function useStarter(gatewayUrl: string): StarterControl {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const choose = (id: StarterSpaceId) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const run = async () => {
      const response = await fetch(gatewayHref(gatewayUrl, `/api/blackboard/starters/${encodeURIComponent(id)}`), {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mutationId: `m_${randomUUID().replace(/-/g, "")}` }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Starter request failed (${response.status})`);
      await queryClient.invalidateQueries({ queryKey: spaceKey(gatewayUrl) });
    };
    run().catch((error: unknown) => {
      logFailure("starter", error);
      setNotice(STARTER_FAILED);
    }).finally(() => setBusy(false));
  };

  return { choose, busy, notice };
}
