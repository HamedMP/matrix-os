"use client";

/**
 * Choosing a starter space or a suggested app on the empty board (spec 2797 →
 * Decisions → Empty first board; Apps worth suggesting first): one tap asks
 * the gateway to copy the template into the owner's space
 * (`POST /api/blackboard/starters/:id` or `/suggested/:id`), then reloads the
 * space so the board opens its new home. A suggested app that did not become
 * home is opened as a view. One request at a time, one mutation id per tap, a
 * timeout, and a fixed message on failure.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import { ViewIdSchema } from "@matrix-os/contracts/blackboard";
import { logFailure } from "../compose/messages";
import type { StarterSpaceId, SuggestedAppId } from "./types";
import { useOpenView } from "./open-view";
import { spaceKey } from "./useBoard";
import { gatewayHref } from "./gateway-href";

const TIMEOUT_MS = 15_000;
export const STARTER_FAILED = "Matrix could not set up that space. Try again in a moment.";
export const SUGGESTED_APP_FAILED = "Matrix could not add that app. Try again in a moment.";

export interface StarterControl {
  choose(id: StarterSpaceId): void;
  chooseApp(id: SuggestedAppId): void;
  busy: boolean;
  notice: string | null;
}

export function useStarter(gatewayUrl: string): StarterControl {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const copy = (path: string, failed: string, then: (body: unknown) => void) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const run = async () => {
      const response = await fetch(gatewayHref(gatewayUrl, path), {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mutationId: `m_${randomUUID().replace(/-/g, "")}` }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Template request failed (${response.status})`);
      const body: unknown = await response.json();
      await queryClient.invalidateQueries({ queryKey: spaceKey(gatewayUrl) });
      then(body);
    };
    run().catch((error: unknown) => {
      logFailure("template copy", error);
      setNotice(failed);
    }).finally(() => setBusy(false));
  };

  const choose = (id: StarterSpaceId) => copy(`/api/blackboard/starters/${encodeURIComponent(id)}`, STARTER_FAILED, () => undefined);

  const chooseApp = (id: SuggestedAppId) => copy(`/api/blackboard/suggested/${encodeURIComponent(id)}`, SUGGESTED_APP_FAILED, (body) => {
    const { viewId, home } = (body ?? {}) as { viewId?: unknown; home?: unknown };
    const parsed = ViewIdSchema.safeParse(viewId);
    if (!parsed.success) throw new Error("Suggested app answer not understood");
    if (home !== true) useOpenView.getState().open(parsed.data);
  });

  return { choose, chooseApp, busy, notice };
}
