import { useCallback, useEffect, useRef, useState } from "react";
import { guardianUnavailable, logGuardianTipsFailure, type GuardianTipsClient } from "./client.js";

export * from "./client.js";
export * from "./setup-tips-switch.js";
export { isGuardianTipMessageId } from "@matrix-os/contracts/onboarding-guardian";

/** Client-owned copy only: server error text is never shown. */
export const GUARDIAN_TIPS_COPY = {
  label: "Setup tips",
  description: "Matrix may send tips when setup gets stuck.",
  loadFailed: "Setup tips settings are unavailable right now.",
  saveFailed: "Couldn't update setup tips. Try again.",
  stop: "Stop these tips",
  stopped: "Tips are off. You can turn them back on in Settings.",
  stopFailed: "Couldn't stop tips. Try again.",
} as const;

export type GuardianTipsPhase = "loading" | "hidden" | "ready" | "failed";

export interface GuardianTipsSettingModel {
  phase: GuardianTipsPhase;
  /** Tips are on (not muted). Optimistic while a change is in flight. */
  enabled: boolean;
  pending: boolean;
  error: string | null;
  setEnabled(next: boolean): void;
}

/** Settings "Setup tips" switch: loads the mute state, then toggles it optimistically. */
export function useGuardianTipsSetting(client: GuardianTipsClient): GuardianTipsSettingModel {
  const [phase, setPhase] = useState<GuardianTipsPhase>("loading");
  const [enabled, setEnabledState] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    client.muted(controller.signal).then((muted) => {
      if (controller.signal.aborted) return;
      setEnabledState(!muted);
      setPhase("ready");
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (guardianUnavailable(failure)) {
        setPhase("hidden");
        return;
      }
      logGuardianTipsFailure("state", failure);
      setPhase("failed");
      setError(GUARDIAN_TIPS_COPY.loadFailed);
    });
    return () => controller.abort();
  }, [client]);

  const setEnabled = useCallback((next: boolean) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    setEnabledState(next);
    setPending(true);
    setError(null);
    client.setMuted(!next, signal).then(() => {
      if (signal.aborted) return;
      setPending(false);
    }).catch((failure: unknown) => {
      if (signal.aborted) return;
      logGuardianTipsFailure("mute", failure);
      setEnabledState(!next);
      setPending(false);
      setError(GUARDIAN_TIPS_COPY.saveFailed);
    });
  }, [client]);

  return { phase, enabled, pending, error, setEnabled };
}

export type GuardianStopTipsState = "idle" | "pending" | "stopped" | "failed";

/** "Stop these tips" under a Guardian chat tip: one mute request, retryable on failure. */
export function useGuardianStopTips(client: GuardianTipsClient): { state: GuardianStopTipsState; stop(): void } {
  const [state, setState] = useState<GuardianStopTipsState>("idle");
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  const stop = useCallback(() => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    setState("pending");
    client.setMuted(true, signal).then(() => {
      if (!signal.aborted) setState("stopped");
    }).catch((failure: unknown) => {
      if (signal.aborted) return;
      logGuardianTipsFailure("stop", failure);
      setState("failed");
    });
  }, [client]);

  return { state, stop };
}
