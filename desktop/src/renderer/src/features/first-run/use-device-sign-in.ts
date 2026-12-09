import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";

export type DeviceSignInPhase = "idle" | "starting" | "waiting" | "authorized" | "expired" | "wrong-account" | "error";

const POLL_INTERVAL_MS = 2_000;

export interface DeviceSignIn {
  phase: DeviceSignInPhase;
  userCode: string | null;
  verificationUri: string | null;
  /** When the code expires (ms epoch); the wait never outlives it (R36). */
  expiresAt: number | null;
  start(intent: "sign-in" | "sign-up"): Promise<void>;
  cancel(): void;
  reopen(): void;
}

/**
 * The existing device flow (`auth:start-device-flow`, `auth:poll`) with an owner and a deadline: polling
 * stops on Cancel, on unmount, on approval and when the code expires, which shows "Code expired" rather
 * than an endless spinner. The token stays in the main process; this hook only sees the status.
 */
export function useDeviceSignIn(onAuthorized: () => void, now: () => number = Date.now): DeviceSignIn {
  const [phase, setPhase] = useState<DeviceSignInPhase>("idle");
  const [userCode, setUserCode] = useState<string | null>(null);
  const [verificationUri, setVerificationUri] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const run = useRef(0);

  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => () => { run.current += 1; stop(); }, [stop]);

  const openBrowser = useCallback((url: string) => {
    void invoke("shell:open-external", { url }).catch((error: unknown) => {
      console.warn("[first-run] browser open failed:", error instanceof Error ? error.name : "UnknownError");
    });
  }, []);

  const start = useCallback(async (intent: "sign-in" | "sign-up") => {
    stop();
    const current = ++run.current;
    setPhase("starting");
    try {
      const code = await invoke("auth:start-device-flow", { intent });
      if (current !== run.current) return;
      const deadline = now() + code.expiresIn * 1_000;
      setUserCode(code.userCode);
      setVerificationUri(code.verificationUri);
      setExpiresAt(deadline);
      setPhase("waiting");
      openBrowser(code.verificationUri);
      timer.current = setInterval(() => {
        if (now() >= deadline) {
          stop();
          setPhase("expired");
          return;
        }
        void invoke("auth:poll", {}).then(async (result) => {
          if (current !== run.current) return;
          if (result.status === "authorized") {
            stop();
            await useConnection.getState().refresh();
            if (current !== run.current) return;
            if (useConnection.getState().status === "signed-in") {
              setPhase("authorized");
              onAuthorized();
            } else setPhase("error");
          } else if (result.status === "expired") {
            stop();
            setPhase(result.reason === "preview_account_mismatch" ? "wrong-account" : "expired");
          }
        }).catch((error: unknown) => {
          if (current !== run.current) return;
          console.warn("[first-run] sign-in poll failed:", error instanceof Error ? error.name : "UnknownError");
          stop();
          setPhase("error");
        });
      }, POLL_INTERVAL_MS);
    } catch (error: unknown) {
      if (current !== run.current) return;
      console.warn("[first-run] sign-in start failed:", error instanceof Error ? error.name : "UnknownError");
      setPhase("error");
    }
  }, [now, onAuthorized, openBrowser, stop]);

  const cancel = useCallback(() => {
    run.current += 1;
    stop();
    setPhase("idle");
    setUserCode(null);
    setExpiresAt(null);
  }, [stop]);

  const reopen = useCallback(() => {
    if (verificationUri) openBrowser(verificationUri);
  }, [openBrowser, verificationUri]);

  return { phase, userCode, verificationUri, expiresAt, start, cancel, reopen };
}
