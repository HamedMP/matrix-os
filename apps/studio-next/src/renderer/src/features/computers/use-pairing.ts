import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { fixtureActive } from "@/platform/launch";
import { ComputeApiError, errorCopy, type InstallCommand, type InstallOptions, type Readiness } from "./api";
import { FIXTURE_ENROLLMENT, FIXTURE_INSTALL, FIXTURE_READINESS } from "./fixtures";
import { pairingReducer, pollTarget, type PairingState } from "./pairing";
import { computeApi, useNodesStore } from "./store";

const POLL_MS = 3_000;
const ISSUE_DEBOUNCE_MS = 250;

export interface PairingController {
  state: PairingState;
  install: InstallCommand | null;
  installError: string | null;
  issuing: boolean;
  now: number;
  /** Readiness to show beside a request (fixture: the Figma checks). */
  previewReadiness: Readiness | null;
  lookUp(userCode: string): void;
  decide(decision: "approve" | "deny"): void;
  reissue(): void;
  /** False until the person asks for the command: opening the page never mints a pairing code. */
  requested: boolean;
  request(): void;
}

/** Once asked for in this window, reopening Add a computer shows the command again at once. */
let askedThisSession = false;

/**
 * Issues the install command for the chosen options (87.1), polls for the computer that runs it,
 * then drives Approve/Deny and the readiness checks (87.2). Every call is bounded and cancelled
 * when the tab closes.
 */
export function usePairing(options: InstallOptions, initialCode: string | null): PairingController {
  const figma = fixtureActive("figma");
  const [state, dispatch] = useReducer(pairingReducer, undefined, (): PairingState => (figma ? { phase: "pending", enrollment: FIXTURE_ENROLLMENT } : { phase: "idle" }));
  const [install, setInstall] = useState<InstallCommand | null>(figma ? FIXTURE_INSTALL : null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [now, setNow] = useState(() => (figma ? Date.parse(FIXTURE_INSTALL.expiresAt) - 13 * 60_000 - 42_000 : Date.now()));
  const [nonce, setNonce] = useState(0);
  const [requested, setRequested] = useState(() => figma || askedThisSession || initialCode !== null);
  const optionsKey = `${options.os}|${options.footprint}|${options.transport}|${options.browserSidecar}|${options.keepAwake}`;
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // 87.1: one owner-bound code per option set (the platform hands the same code back for 10 minutes).
  useEffect(() => {
    if (figma || !requested) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setIssuing(true);
      try {
        const issued = await computeApi.installCommand(options);
        if (cancelled) return;
        setInstall(issued);
        setInstallError(null);
        if (!initialCode) dispatch({ type: "code", userCode: issued.userCode, expiresAt: issued.expiresAt });
      } catch (error: unknown) {
        if (!cancelled) setInstallError(errorCopy(error));
      } finally {
        if (!cancelled) setIssuing(false);
      }
    }, ISSUE_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
    // optionsKey captures every field of `options`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [figma, optionsKey, nonce, initialCode, requested]);

  useEffect(() => {
    if (initialCode && !figma) dispatch({ type: "code", userCode: initialCode, expiresAt: null });
  }, [initialCode, figma]);

  // Poll the platform for the enrollment, then for readiness.
  const target = figma ? null : pollTarget(state);
  const targetKey = target ? `${target.kind}:${target.kind === "lookup" ? target.userCode : target.nodeId}` : null;
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        if (target.kind === "lookup") dispatch({ type: "found", enrollment: await computeApi.lookup(target.userCode) });
        else dispatch({ type: "readiness", readiness: await computeApi.readiness(target.nodeId) });
      } catch (error: unknown) {
        if (error instanceof ComputeApiError && error.code === "not_found") dispatch({ type: "not-found" });
        else if (!(error instanceof ComputeApiError && error.code === "limited")) console.warn("[computers] pairing poll failed", error instanceof Error ? error.message : "unknown");
      }
      if (!cancelled) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
    // targetKey identifies `target`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  // The countdown and expiry clock.
  useEffect(() => {
    if (figma) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      dispatch({ type: "tick", now: at });
    }, 1_000);
    return () => clearInterval(timer);
  }, [figma]);

  const decide = useCallback((decision: "approve" | "deny") => {
    if (state.phase !== "pending") return;
    if (figma) return;
    const code = state.enrollment.userCode;
    dispatch({ type: "decide", decision });
    computeApi.decide(code, decision).then(
      (result) => {
        if (!alive.current) return;
        dispatch({ type: "decided", result });
        void useNodesStore.getState().refresh();
      },
      (error: unknown) => { if (alive.current) dispatch({ type: "failed", message: errorCopy(error) }); },
    );
  }, [state, figma]);

  const lookUp = useCallback((userCode: string) => {
    if (figma) return;
    dispatch({ type: "reset" });
    dispatch({ type: "code", userCode, expiresAt: null });
  }, [figma]);

  return {
    state,
    install,
    installError,
    issuing,
    now,
    previewReadiness: figma ? FIXTURE_READINESS : state.phase === "approved" ? state.readiness : null,
    lookUp,
    decide,
    reissue: () => { askedThisSession = true; setRequested(true); setNonce((value) => value + 1); },
    requested,
    request: () => { askedThisSession = true; setRequested(true); },
  };
}
