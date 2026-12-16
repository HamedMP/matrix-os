"use client";

/**
 * Opens a built-in view from the system button (spec 2797 → Today's Matrix,
 * rebuilt with views). The gateway returns the owner's own copy, creating it
 * from the OS template on first use (`POST /api/blackboard/builtins/:id`);
 * the board then shows it until the owner goes home.
 */
import { useState } from "react";
import { logFailure } from "../compose/messages";
import { useOpenView, type BuiltinView } from "./open-view";
import { gatewayHref } from "./gateway-href";

const TIMEOUT_MS = 10_000;
export const BUILTIN_FAILED = "Matrix could not open that. Try again in a moment.";

export function useBuiltinView(gatewayUrl: string): { open(id: BuiltinView, onFail?: () => void): void; notice: string | null } {
  const [notice, setNotice] = useState<string | null>(null);
  /** `onFail` replaces the notice: Settings falls back to today's Settings so it is always reachable. */
  const open = (id: BuiltinView, onFail?: () => void) => {
    setNotice(null);
    const run = async () => {
      const response = await fetch(gatewayHref(gatewayUrl, `/api/blackboard/builtins/${id}`), {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Built-in view request failed (${response.status})`);
      const body = (await response.json()) as { viewId?: unknown };
      if (typeof body.viewId !== "string" || !/^view_[0-9A-HJKMNP-TV-Z]{8,26}$/.test(body.viewId)) throw new Error("Built-in view answer not understood");
      useOpenView.getState().open(body.viewId, id);
    };
    run().catch((error: unknown) => {
      logFailure("built-in view", error);
      if (onFail) onFail();
      else setNotice(BUILTIN_FAILED);
    });
  };
  return { open, notice };
}
