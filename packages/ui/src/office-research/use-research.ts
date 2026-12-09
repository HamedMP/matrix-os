import { useCallback, useEffect, useRef, useState } from "react";
import { parseResearchAnswer, RESEARCH_DEADLINE_MS, RESEARCH_LIMITS, ResearchError, type ResearchAnswer, type ResearchClient } from "./research-model.js";

export type ResearchState =
  | { phase: "idle" }
  | { phase: "loading"; query: string }
  | { phase: "answered"; query: string; answer: ResearchAnswer }
  | { phase: "failed"; query: string }
  | { phase: "timed_out"; query: string };

interface Run { id: number; controller: AbortController; timer: ReturnType<typeof setTimeout> }

/**
 * One research request at a time, with a deadline. A newer ask, Cancel, the deadline or unmount aborts
 * the running request; a late reply from an aborted run is ignored.
 */
export function useResearch(client: ResearchClient, deadlineMs = RESEARCH_DEADLINE_MS) {
  const [state, setState] = useState<ResearchState>({ phase: "idle" });
  const run = useRef<Run | null>(null);
  const nextId = useRef(0);

  const stop = useCallback(() => {
    const current = run.current;
    if (!current) return;
    clearTimeout(current.timer);
    current.controller.abort();
    run.current = null;
  }, []);

  /** `onAnswer` runs once, when this request's answer is accepted (never for an aborted or late reply). */
  const ask = useCallback((raw: string, onAnswer?: (answer: ResearchAnswer, query: string) => void) => {
    const query = raw.trim().slice(0, RESEARCH_LIMITS.queryChars);
    if (!query) return;
    stop();
    const id = ++nextId.current;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (run.current?.id !== id) return;
      stop();
      setState({ phase: "timed_out", query });
    }, deadlineMs);
    run.current = { id, controller, timer };
    setState({ phase: "loading", query });
    client.ask({ query }, controller.signal).then(
      (reply) => {
        if (run.current?.id !== id) return;
        stop();
        let answer: ResearchAnswer;
        try {
          answer = parseResearchAnswer(reply);
        } catch (error) {
          console.warn("[research] answer rejected", error instanceof ResearchError ? error.code : "UnknownError");
          setState({ phase: "failed", query });
          return;
        }
        setState({ phase: "answered", query, answer });
        onAnswer?.(answer, query);
      },
      (error: unknown) => {
        if (run.current?.id !== id) return;
        stop();
        console.warn("[research] ask failed", error instanceof ResearchError ? error.code : error instanceof Error ? error.name : "UnknownError");
        setState({ phase: "failed", query });
      },
    );
  }, [client, deadlineMs, stop]);

  /** Stops the running request; returns its question so the input can take it back. */
  const cancel = useCallback((): string | null => {
    if (state.phase !== "loading") return null;
    stop();
    setState({ phase: "idle" });
    return state.query;
  }, [state, stop]);

  useEffect(() => stop, [stop]);

  return { state, ask, cancel };
}
