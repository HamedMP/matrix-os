import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrainOnboardingStateSchema, brainErrorCopy, type BrainNotedChip, type BrainOnboardingState, type BrainOnboardingSummary } from "@matrix-os/contracts/brain";
import { OnboardingRequestError, type OnboardingClient } from "./onboarding-client.js";

type CompletionPhase = { kind: "summary"; failed: boolean } | { kind: "done"; summary: BrainOnboardingSummary };

export type HerPhase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "session"; session: BrainOnboardingState }
  | CompletionPhase;

async function readSummary(client: OnboardingClient): Promise<CompletionPhase> {
  try {
    return { kind: "done", summary: await client.summary() };
  } catch (failure: unknown) {
    console.warn("[brain] onboarding summary unavailable:", failure instanceof Error ? failure.name : typeof failure);
    return { kind: "summary", failed: true };
  }
}

/**
 * Her onboarding state: resumes the active session at its stage (O-8), applies every write with the
 * revision it was based on, and on a 409 adopts the server's current session instead of dropping it.
 */
export function useHerOnboarding(client: OnboardingClient) {
  const [phase, setPhase] = useState<HerPhase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingNotesSession, setPendingNotesSession] = useState<string | null>(null);
  const sessionRef = useRef<BrainOnboardingState | null>(null);
  const lifetime = useRef<object | null>(null);
  useLayoutEffect(() => {
    lifetime.current = {};
    return () => { lifetime.current = null; };
  }, [client]);

  const adopt = useCallback((session: BrainOnboardingState) => {
    sessionRef.current = session;
    setPhase({ kind: "session", session });
  }, []);

  const fail = useCallback((error: unknown) => {
    if (error instanceof OnboardingRequestError && error.status === 409) {
      const current = BrainOnboardingStateSchema.safeParse(error.current);
      if (current.success) {
        adopt(current.data);
        setNotice("This changed in another window. You're seeing the latest.");
        return;
      }
    }
    setNotice(brainErrorCopy(error instanceof OnboardingRequestError ? error.code : undefined));
  }, [adopt]);

  useEffect(() => {
    let cancelled = false;
    sessionRef.current = null;
    setPendingNotesSession(null);
    setNotice(null);
    setBusy(false);
    setPhase({ kind: "loading" });
    const resume = async () => {
      const saved = await client.get();
      if (cancelled) return;
      if (saved?.stage === "done") {
        const completion = await readSummary(client);
        if (!cancelled) {
          sessionRef.current = completion.kind === "done" ? null : saved;
          setPhase(completion);
        }
        return;
      }
      const session = saved ?? await client.start();
      if (!cancelled) adopt(session);
    };
    void resume().catch((error: unknown) => {
      if (!cancelled) setPhase({ kind: "error", message: brainErrorCopy(error instanceof OnboardingRequestError ? error.code : undefined) });
    });
    return () => { cancelled = true; };
  }, [client, adopt]);

  const run = useCallback(async (action: (session: BrainOnboardingState) => Promise<BrainOnboardingState | void>) => {
    const session = sessionRef.current;
    const scope = lifetime.current;
    if (!session || busy || !scope) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await action(session);
      if (next && lifetime.current === scope) adopt(next);
    } catch (error: unknown) {
      if (lifetime.current === scope) fail(error);
    } finally {
      if (lifetime.current === scope) setBusy(false);
    }
  }, [adopt, busy, fail]);

  return {
    phase, busy, notice,
    notesPending: phase.kind === "session" && phase.session.id === pendingNotesSession,
    begin: () => run((s) => client.advance(s.id, s.revision, "life")),
    answer: (text: string) => run((s) => client.answer(s.id, s.revision, text)),
    updateNoted: (noted: BrainNotedChip[]) => run((s) => client.updateNoted(s.id, s.revision, noted)),
    toLearned: () => run((s) => client.advance(s.id, s.revision, "learned")),
    toSources: () => run(s => client.advance(s.id, s.revision, "sources")),
    toAnalysis: () => run(s => client.advance(s.id, s.revision, "analysing")),
    /** Confirms the candidates the owner was shown (`reviewed`), nothing added since. */
    confirmLearned: (reviewed: ReadonlyArray<{ id: string; revision: number }>) => run(async s => {
      const result = await client.confirmLearned(s.id, s.revision, reviewed);
      setPendingNotesSession(result.notesPending ? s.id : null);
      return result;
    }),
    retryPersonNotes: () => run(async s => {
      const result = await client.retryPersonNotes();
      setPendingNotesSession(result.notesPending ? s.id : null);
    }),
    backToLife: () => run((s) => client.advance(s.id, s.revision, "life")),
    /** Picks up turns made by voice on the gateway; adopts only a newer revision. */
    refresh: async () => {
      const current = sessionRef.current;
      if (!current) return;
      try {
        const latest = await client.get();
        if (latest && latest.revision > current.revision) adopt(latest);
      } catch (error: unknown) {
        console.debug("[brain] onboarding refresh failed:", error instanceof Error ? error.name : typeof error);
      }
    },
    finish: async () => {
      const scope = lifetime.current;
      let completedWithSummary = false;
      await run(async (s) => {
        const completed = s.stage === "done" ? s : await client.complete(s.id, s.revision);
        if (lifetime.current !== scope) return;
        sessionRef.current = completed;
        setPhase({ kind: "summary", failed: false });
        const completion = await readSummary(client);
        if (lifetime.current !== scope) return;
        completedWithSummary = completion.kind === "done";
        if (completedWithSummary) sessionRef.current = null;
        setPhase(completion);
      });
      return completedWithSummary;
    },
  };
}
