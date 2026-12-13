import { useCallback, useEffect, useRef, useState } from "react";
import { BrainErrorCodeSchema, brainErrorCopy } from "@matrix-os/contracts/brain";
import { BrainRequestError } from "../brain/brain-client.js";
import {
  parseResearchResult, parseResearchRetrieval, RESEARCH_DEADLINE_MS, RESEARCH_LIMITS, ResearchError,
  type ResearchClient, type ResearchResult, type ResearchRetrieval,
} from "./research-model.js";

export const RESEARCH_FAILED_COPY = "Couldn't research that right now.";

/**
 * `done` carries every WS-7 status; `failed` and `timed_out` here are the transport and deadline outcomes.
 * Those two keep the retrieval that already arrived, as WS-7's `useBrainAsk` keeps its sources on error.
 */
export type ResearchState =
  | { phase: "idle" }
  | { phase: "loading"; question: string; retrieval: ResearchRetrieval | null }
  | { phase: "done"; question: string; result: ResearchResult }
  | { phase: "failed"; question: string; message: string; retrieval: ResearchRetrieval | null }
  | { phase: "timed_out"; question: string; retrieval: ResearchRetrieval | null };

interface Run { id: number; timer: ReturnType<typeof setTimeout> }

/** The sources on screen for a state: what retrieval returned, or the result's own. */
export function researchRetrieval(state: ResearchState): ResearchRetrieval | null {
  switch (state.phase) {
    case "idle": return null;
    case "done": return { sources: state.result.sources, searched: state.result.scope.searched };
    default: return state.retrieval;
  }
}

/** Keeps the retrieval on screen when the next state is the same question again (a retry or an ending). */
function keptRetrieval(current: ResearchState, question: string): ResearchRetrieval | null {
  return current.phase !== "idle" && current.question === question ? researchRetrieval(current) : null;
}

function failureCopy(error: unknown): string {
  if (error instanceof BrainRequestError && BrainErrorCodeSchema.safeParse(error.code).success) return brainErrorCopy(error.code);
  return RESEARCH_FAILED_COPY;
}

function errorName(error: unknown): string {
  if (error instanceof BrainRequestError) return error.code ?? `http_${error.status}`;
  if (error instanceof ResearchError) return error.code;
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * WS-7's `useBrainAsk` behaviour (sources first from `askSources`, then the answer from `ask`; a newer
 * question supersedes an older one; a retry keeps its sources on screen), plus what Research needs on
 * top: Stop, and a last-resort client deadline past WS-7's 40 s ask transport (RESEARCH_DEADLINE_MS).
 * swarm-stub: useBrainAsk from WS-7 — swap to it once it gains cancel and a deadline. `BrainClient`
 * calls take no AbortSignal yet, so Stop and the deadline drop the reply rather than abort the request.
 * swarm-stub: AbortSignal from WS-7 c20381e11c — once integrated, pass the run's signal as the second
 * argument to `ask` and `askSources`. Aborting the HTTP call does not prove the provider stopped.
 */
export function useResearch(client: ResearchClient, deadlineMs = RESEARCH_DEADLINE_MS) {
  const [state, setState] = useState<ResearchState>({ phase: "idle" });
  const run = useRef<Run | null>(null);
  const nextId = useRef(0);

  const stop = useCallback(() => {
    if (run.current) clearTimeout(run.current.timer);
    run.current = null;
  }, []);

  /** `onResult` runs once, when this request's result is accepted (never for a stopped or late reply). */
  const ask = useCallback((raw: string, onResult?: (result: ResearchResult, question: string) => void) => {
    const question = raw.trim().slice(0, RESEARCH_LIMITS.questionChars);
    if (!question) return;
    stop();
    const id = ++nextId.current;
    const live = () => run.current?.id === id;
    const timer = setTimeout(() => {
      if (!live()) return;
      stop();
      setState((current) => ({ phase: "timed_out", question, retrieval: keptRetrieval(current, question) }));
    }, deadlineMs);
    run.current = { id, timer };
    // A retry of the same question keeps its sources on screen while it runs again.
    setState((current) => ({ phase: "loading", question, retrieval: keptRetrieval(current, question) }));
    const request = { question, scope: { kind: "all" as const } };
    client.askSources(request).then((reply) => {
      const retrieval = parseResearchRetrieval(reply);
      if (live() && retrieval) setState((current) => (current.phase === "loading" ? { ...current, retrieval } : current));
    }, (error: unknown) => {
      // The answer call still runs and carries its own sources.
      if (live()) console.debug("[research] sources unavailable:", errorName(error));
    });
    client.ask(request).then((reply) => {
      if (!live()) return;
      stop();
      let result: ResearchResult;
      try {
        result = parseResearchResult(reply);
      } catch (error) {
        console.warn("[research] result rejected", errorName(error));
        setState((current) => ({ phase: "failed", question, message: RESEARCH_FAILED_COPY, retrieval: keptRetrieval(current, question) }));
        return;
      }
      setState({ phase: "done", question, result });
      onResult?.(result, question);
    }, (error: unknown) => {
      if (!live()) return;
      stop();
      console.warn("[research] ask failed", errorName(error));
      setState((current) => ({ phase: "failed", question, message: failureCopy(error), retrieval: keptRetrieval(current, question) }));
    });
  }, [client, deadlineMs, stop]);

  /** Stops the running request; returns its question so the input can take it back. */
  const cancel = useCallback((): string | null => {
    if (state.phase !== "loading") return null;
    stop();
    setState({ phase: "idle" });
    return state.question;
  }, [state, stop]);

  useEffect(() => stop, [stop]);

  return { state, ask, cancel };
}
